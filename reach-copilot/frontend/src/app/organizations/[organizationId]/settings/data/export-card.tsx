"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { useAnnounceChange } from "@/lib/announce";
import { api, ApiError } from "@/lib/api/client";
import { jobRunSchema, useJobRun, type JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import { formatMoment } from "../dates";
import { LoadError, LoadingRows } from "../parts";

const stateSchema = z.object({
  /** The newest file that can be downloaded. */
  export: z
    .object({
      id: z.string(),
      created_at: z.string(),
      expires_at: z.string(),
      size_bytes: z.number(),
    })
    .nullable(),
  /** The newest attempt to make one. */
  run: jobRunSchema.nullable(),
});

type State = z.infer<typeof stateSchema>;

const isGoing = (run: JobRun | null | undefined) =>
  run?.status === "queued" || run?.status === "running";

export function ExportCard() {
  const { id, apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = ["organizations", id, "data-export"];
  const state = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.get(apiPath("/data-export"), stateSchema, { signal }),
  });
  const start = useMutation({
    mutationFn: () => api.post(apiPath("/data-export"), jobRunSchema),
    onSuccess: (run) =>
      client.setQueryData<State>(queryKey, (old) => ({ export: old?.export ?? null, run })),
  });

  const known = state.data?.run ?? null;
  const { run: followed } = useJobRun(id, isGoing(known) ? (known?.id ?? null) : null);
  const run = followed ?? known;
  const isFinished = isGoing(known) && followed !== undefined && !isGoing(followed);
  useEffect(() => {
    // Asks for the finished file.
    if (isFinished) {
      void client.invalidateQueries({ queryKey: ["organizations", id, "data-export"] });
    }
  }, [isFinished, client, id]);

  const file = state.data?.export;
  const going = isGoing(run) || isFinished;
  useAnnounceChange(state.data ? (going ? "Collecting your data" : file ? "Your export is ready" : "") : null);

  return (
    <Card
      title="Export your data"
      description="One ZIP file with your organization's data."
    >
      <div className="flex max-w-prose flex-col gap-2 text-muted">
        <p>
          It holds a table for each kind of data, the files of your knowledge base, and a README
          that explains them. Passwords, secret keys and the texts of AI answers are left out.
        </p>
        <p>
          The file can hold personal data, so only owners can download it. We delete our copy
          after 3 days.
        </p>
      </div>
      {state.isPending ? (
        <LoadingRows label="Loading your export" />
      ) : state.isError ? (
        <LoadError title="Your export could not be loaded" query={state} />
      ) : (
        <>
          {file && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line p-3">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="font-medium">Data of {formatMoment(file.created_at)}</p>
                <p className="text-small text-muted">
                  {formatSize(file.size_bytes)}. Available until {formatMoment(file.expires_at)}.
                </p>
              </div>
              <a
                href={`/api/v1${apiPath(`/data-export/${file.id}/file`)}`}
                download
                className={buttonClass()}
              >
                Download
              </a>
            </div>
          )}
          <p role="status" className="text-muted empty:hidden">
            {going ? progressOf(run) : null}
          </p>
          {!going && run?.status === "failed" && (
            <Notice tone="danger">
              <p>The last export did not finish. {run.error?.message}</p>
            </Notice>
          )}
          <FormProblem error={start.error instanceof ApiError ? start.error : null} />
          <div>
            <Button
              variant={file ? "secondary" : "primary"}
              loading={going || start.isPending}
              onClick={() => start.mutate()}
            >
              {file ? "Make a new export" : "Export data"}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function progressOf(run: JobRun | null) {
  const part = run?.total ? ` ${Math.round((100 * (run.done ?? 0)) / run.total)}%.` : "";
  return `Collecting your data.${part} You can leave this page and come back.`;
}

function formatSize(bytes: number) {
  const [unit, size] =
    bytes < 1_000_000 ? ["kilobyte", bytes / 1_000] : ["megabyte", bytes / 1_000_000];
  return new Intl.NumberFormat("en", {
    style: "unit",
    unit,
    maximumFractionDigits: 1,
  } as Intl.NumberFormatOptions).format(Math.max(size as number, 0.1));
}
