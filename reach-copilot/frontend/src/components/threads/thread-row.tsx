"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatAge } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { GooglePosition } from "./google-position";
import { PositionHistory } from "./position-history";
import { ThreadActions } from "./thread-actions";
import { useThread, type Thread } from "./thread-api";
import { INTENT_TYPES, threadTitle } from "./wording";

/** What a list shows about Google. "history" adds the earlier positions. */
export type PositionDisplay = "none" | "latest" | "history";

/** Titles and snippets are outside text, so they are only ever shown as plain text. */
export function ThreadRow({
  thread,
  position,
  onStatusChanged,
}: {
  thread: Thread;
  position: PositionDisplay;
  onStatusChanged: () => void;
}) {
  const { pagePath } = useOrganization();
  const historyId = useId();
  const [showsHistory, setShowsHistory] = useState(false);
  const { community, posted_at: postedAt, assignee, score, status } = thread;
  const facts = [
    community && `r/${community}`,
    postedAt ? `Posted ${formatAge(postedAt)}` : "Date unknown",
    assignee && `Assigned to ${assignee.name}`,
  ];
  return (
    <li className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
          <h2 className="font-medium">
            <Link
              href={pagePath(`/opportunities/${thread.id}`)}
              className={`${linkClass} wrap-anywhere`}
            >
              {threadTitle(thread)}
            </Link>
          </h2>
          <p className="text-small wrap-anywhere text-muted">{facts.filter(Boolean).join(" · ")}</p>
          {thread.snippet && (
            <p className="line-clamp-2 max-w-prose text-small wrap-anywhere">{thread.snippet}</p>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <ScoreBadge score={score} />
            {score && (
              <Badge tone={score.intent_level === "high" ? "accent" : "neutral"}>
                {INTENT_TYPES[score.intent_type]}
              </Badge>
            )}
            {status === "saved" && <Badge tone="success">Saved</Badge>}
            {status === "dismissed" && <Badge>Dismissed</Badge>}
          </div>
          {position !== "none" && <GooglePosition thread={thread} />}
        </div>
        <ThreadActions thread={thread} onStatusChanged={onStatusChanged} />
      </div>
      {position === "history" && (
        <div className="flex flex-col items-start gap-3">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-3"
            aria-expanded={showsHistory}
            aria-controls={showsHistory ? historyId : undefined}
            aria-label={`Position history of ${threadTitle(thread)}`}
            onClick={() => setShowsHistory(!showsHistory)}
          >
            Position history
            {showsHistory ? (
              <ChevronUp aria-hidden className="size-4" />
            ) : (
              <ChevronDown aria-hidden className="size-4" />
            )}
          </Button>
          {showsHistory && (
            <div id={historyId} className="w-full">
              <LoadedHistory threadId={thread.id} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function ScoreBadge({ score }: { score: Thread["score"] }) {
  if (!score) return <Badge>Not scored yet</Badge>;
  if (!score.is_opportunity) return <Badge>Not worth answering</Badge>;
  return <Badge tone="accent">Score {score.total} of 100</Badge>;
}

function LoadedHistory({ threadId }: { threadId: string }) {
  const { data, error, isFetching, refetch } = useThread(threadId);
  if (data) return <PositionHistory findings={data.found_by} />;
  if (error) {
    return (
      <ErrorState
        title="The history could not be loaded"
        description={describeError(error as ApiError)}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <Loading label="Loading the history">
      <Skeleton className="h-24 w-full" />
    </Loading>
  );
}
