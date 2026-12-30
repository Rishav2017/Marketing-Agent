import { useState } from "react";
import { Pager } from "@/components/pager";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useRevisions, VERSIONS_PAGE_SIZE, type Revision } from "../reply-api";
import { CHANGE_WORDS } from "../wording";

interface VersionHistoryProps {
  threadId: string;
  draftId: string;
  label: string;
}

export function VersionHistory({ threadId, draftId, label }: VersionHistoryProps) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const { data, error, isFetching, refetch } = useRevisions(threadId, draftId, page, open);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" size="sm" aria-label={`Versions: ${label}`}>
          Versions
        </Button>
      }
      title={`Versions: ${label}`}
      description="Newest first. Saved versions never change."
    >
      {data ? (
        <>
          <ol className="flex flex-col divide-y divide-line">
            {data.items.map((revision) => (
              <Version key={revision.id} revision={revision} />
            ))}
          </ol>
          <Pager
            label="Pages of versions"
            page={page}
            pageSize={VERSIONS_PAGE_SIZE}
            total={data.total}
            onChange={setPage}
          />
        </>
      ) : error ? (
        <ErrorState
          title="The versions could not be loaded"
          description={describeError(error as ApiError)}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : (
        <Loading label="Loading the versions">
          <Skeleton className="h-40 w-full" />
        </Loading>
      )}
    </Dialog>
  );
}

function Version({ revision }: { revision: Revision }) {
  const { number, change, created_at: at, created_by_email: person, model, text, problems } = revision;
  const who = person ?? "a deleted account";
  return (
    <li className="flex flex-col gap-1 py-3 wrap-anywhere">
      <span className="font-medium">
        Version {number}: {CHANGE_WORDS[change]}
      </span>
      <span className="text-small text-muted">
        {formatDate(at)}, {model ? `${model} for ${who}` : `by ${who}`}
      </span>
      {text === null ? (
        <p className="text-muted">Deleted together with the thread&apos;s text.</p>
      ) : (
        <details>
          <summary className="focus-ring cursor-pointer rounded-small text-accent-ink">
            Show the text
          </summary>
          <p className="mt-1 rounded-control bg-canvas p-3 whitespace-pre-wrap">{text}</p>
          {problems.length > 0 && (
            <div className="mt-2 text-small text-muted">
              <p>Our rules still found this when the AI wrote it:</p>
              <ul className="list-disc pl-5">
                {problems.map(({ message }, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          )}
        </details>
      )}
    </li>
  );
}
