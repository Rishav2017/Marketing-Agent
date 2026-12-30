import { LoaderCircle } from "lucide-react";
import { Notice } from "@/components/ui/notice";
import { asSentence } from "@/lib/api/describe-error";
import type { JobRun } from "@/lib/job-runs";
import { stepWords } from "../wording";
import { isActive } from "./use-followed-run";

/** What a job is doing, or why it stopped. Nothing after it succeeded: the page shows its result. */
export function JobProgress({ run }: { run: JobRun | undefined }) {
  if (isActive(run)) {
    return (
      <div role="status" className="flex gap-2 text-muted">
        <LoaderCircle aria-hidden className="mt-0.5 size-4.5 shrink-0 animate-spin" />
        <p>{stepWords(run!.step, run!.done, run!.total)}. You can leave this page meanwhile.</p>
      </div>
    );
  }
  if (run?.status !== "failed") return null;
  return (
    <Notice tone="danger">
      <p className="wrap-anywhere">
        {asSentence(run.error?.message ?? "This did not finish. Please try again")}
      </p>
    </Notice>
  );
}
