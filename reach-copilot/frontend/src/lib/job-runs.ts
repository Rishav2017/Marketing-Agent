import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { api, ApiError } from "./api/client";

const POLL_MS = 3000;
/** The server sends something at least every 15 seconds. */
const SILENCE_MS = 40_000;
/** After the server refused a stream, for example because too many are open. */
const REOPEN_MS = 30_000;

export const jobRunSchema = z.object({
  id: z.string(),
  /** The name of the job, which says what `resultId` points at. */
  kind: z.string(),
  /** A run that waits for another attempt goes back to "queued". */
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  /** A short code such as "reading_pages". Choose the words to show for it in the page. */
  step: z.string().nullable(),
  done: z.number().nullable(),
  total: z.number().nullable(),
  /** The message is written for customers. */
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  started_by: z.string().nullable(),
  result_id: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

export type JobRun = z.infer<typeof jobRunSchema>;

function isFinished(run: JobRun | undefined) {
  return run?.status === "succeeded" || run?.status === "failed";
}

/** Signed out, not allowed or not found: asking again will not help. */
function isRefused(error: Error | null) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status ?? 0);
}

function parseRun(data: string) {
  try {
    return jobRunSchema.safeParse(JSON.parse(data)).data;
  } catch {
    return undefined;
  }
}

/**
 * Follows a background job until it finishes. Changes arrive as they happen, and by asking
 * every few seconds while the live connection is down. Pass null while there is no run yet.
 *
 * `error` means the run could not be read. A job that failed is a run with status "failed".
 */
export function useJobRun(organizationId: string, runId: string | null) {
  const queryClient = useQueryClient();
  const [isLive, setIsLive] = useState(false);
  const path = `/organizations/${organizationId}/job-runs/${runId}` as const;

  const { data: run, error } = useQuery({
    queryKey: ["job-run", organizationId, runId],
    queryFn: ({ signal }) => api.get(path, jobRunSchema, { signal }),
    enabled: runId !== null,
    refetchInterval: ({ state }) =>
      isLive || isFinished(state.data) || isRefused(state.error) ? false : POLL_MS,
  });

  const shouldFollow = runId !== null && !isFinished(run) && !isRefused(error);

  useEffect(() => {
    if (!shouldFollow) return;
    const queryKey = ["job-run", organizationId, runId];
    let source: EventSource;
    let timer: ReturnType<typeof setTimeout>;

    function reopenAfter(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        source.close();
        setIsLive(false);
        open();
      }, delay);
    }

    function open() {
      source = new EventSource(`/api/v1${path}/events`);
      reopenAfter(SILENCE_MS);
      source.onopen = () => {
        setIsLive(true);
        reopenAfter(SILENCE_MS);
      };
      source.addEventListener("ping", () => reopenAfter(SILENCE_MS));
      source.addEventListener("run", ({ data }: MessageEvent<string>) => {
        reopenAfter(SILENCE_MS);
        const latest = parseRun(data);
        if (!latest) return;
        // An answer still on its way is older than this event and must not replace it.
        void queryClient
          .cancelQueries({ queryKey })
          .then(() => queryClient.setQueryData(queryKey, latest));
      });
      source.onerror = () => {
        setIsLive(false);
        // Browsers reconnect by themselves, unless the server refused.
        if (source.readyState === EventSource.CLOSED) reopenAfter(REOPEN_MS);
      };
    }

    open();
    return () => {
      clearTimeout(timer);
      source.close();
      setIsLive(false);
    };
  }, [shouldFollow, organizationId, runId, path, queryClient]);

  return { run, error, isLive };
}
