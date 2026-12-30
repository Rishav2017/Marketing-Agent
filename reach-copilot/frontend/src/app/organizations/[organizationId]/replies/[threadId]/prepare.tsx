import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { jobRunSchema, type JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import { useReplyAddress, type Reply } from "../reply-api";
import { JobProgress } from "./job-progress";
import { isActive } from "./use-followed-run";

interface PrepareProps {
  threadId: string;
  reply: Reply;
  run: JobRun | undefined;
  aiIsWriting: boolean;
  unsaved: boolean;
  /** One of the AI's drafts is submitted or approved. */
  endsRequest: boolean;
}

/** Starts the research and the two drafts, and shows how far they are. */
export function Prepare(props: PrepareProps) {
  const { threadId, reply, run, aiIsWriting, unsaved, endsRequest } = props;
  const { can } = useOrganization();
  const { reply: path, refresh } = useReplyAddress(threadId);
  const start = useMutation<JobRun, ApiError>({
    mutationFn: () => api.post(`${path}/prepare`, jobRunSchema),
    onSettled: refresh,
  });

  const { missing, findings } = reply;
  const mayStart = can("edit_drafts") && !missing.some((item) => item.stops_research);
  const writesDrafts = missing.length === 0;
  const again = findings !== null;
  return (
    <>
      <JobProgress run={run} />
      {!findings && !isActive(run) && !mayStart && (
        <p className="text-muted">
          {can("edit_drafts")
            ? "The research can start when nothing is missing above."
            : "An Owner or a Reviewer can start the research."}
        </p>
      )}
      {mayStart && !isActive(run) && (
        <div className="flex flex-col items-start gap-2">
          <Button
            variant={again ? "secondary" : "primary"}
            size={again ? "sm" : "md"}
            loading={start.isPending}
            disabled={aiIsWriting || unsaved}
            onClick={() => start.mutate()}
          >
            {again ? "Prepare again" : writesDrafts ? "Research and write two drafts" : "Research"}
          </Button>
          {unsaved ? (
            <p className="text-small text-muted">Save or discard your text first.</p>
          ) : (
            again &&
            writesDrafts && (
              <p className="text-small text-muted">
                Adds a new version to both AI drafts. Earlier versions stay in their history.
                {endsRequest && " This ends the submission or approval."}
              </p>
            )
          )}
        </div>
      )}
      {start.error && <Notice tone="danger">{describeError(start.error)}</Notice>}
    </>
  );
}
