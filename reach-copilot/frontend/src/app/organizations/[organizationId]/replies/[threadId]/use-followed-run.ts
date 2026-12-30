import { useEffect, useRef } from "react";
import { useToast } from "@/components/ui/toast";
import { useJobRun, type JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";

/** A run that ended longer ago was over before the page asked for the reply. */
const RECENT_MS = 60_000;

const DONE: Record<string, string> = {
  prepare_reply: "The preparation is done",
  prepare_reply_unasked: "The preparation is done",
  rewrite_draft: "The draft was rewritten and checked",
  check_revision: "The check is done",
};

export function isActive(run: JobRun | undefined) {
  return run?.status === "queued" || run?.status === "running";
}

/** Follows a job of this page and reads the reply again whenever the job got further. */
export function useFollowedRun(runId: string | null, refresh: () => Promise<void>) {
  const { id } = useOrganization();
  const toast = useToast();
  const { run } = useJobRun(id, runId);
  const watched = useRef<string | null>(null);
  const progress = run && `${run.id} ${run.status} ${run.step} ${run.done}`;

  useEffect(() => {
    if (!run) return;
    const wasActive = watched.current === run.id;
    if (isActive(run)) {
      watched.current = run.id;
      void refresh();
      return;
    }
    watched.current = null;
    const endedAt = Date.parse(run.finished_at ?? "");
    if (wasActive || Date.now() - endedAt < RECENT_MS) void refresh();
    if (wasActive && run.status === "succeeded") {
      toast({ tone: "success", title: DONE[run.kind] ?? "Done" });
    }
    // Only when the run got further, not each time its object is a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress, refresh, toast]);

  return run;
}
