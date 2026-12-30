"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Attention } from "@/components/attention";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { GooglePosition } from "@/components/threads/google-position";
import { PositionHistory } from "@/components/threads/position-history";
import { ThreadActions, useCanSort, useChangeStatus } from "@/components/threads/thread-actions";
import { useThread, type ThreadDetails } from "@/components/threads/thread-api";
import { NoThreadAccess } from "@/components/threads/thread-list";
import { threadTitle } from "@/components/threads/wording";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatAge, formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { usePageTitle } from "@/lib/page-title";
import { ScoreCard } from "./score-card";
import { ThreadTextCard } from "./thread-text-card";

export function Opportunity({ threadId }: { threadId: string }) {
  const { can } = useOrganization();
  if (can("view_work")) return <Loaded threadId={threadId} />;
  return (
    <>
      <PageHeader title="Opportunity" />
      <NoThreadAccess />
    </>
  );
}

function Loaded({ threadId }: { threadId: string }) {
  const { data: thread, error, isFetching, refetch } = useThread(threadId);
  if (thread) return <Details thread={thread} />;
  if (error) {
    const known = error as ApiError;
    // An id that is not one is refused as invalid. To a person that is the same.
    const isMissing = known.status === 404 || known.status === 422;
    return (
      <ErrorState
        titleAs="h1"
        title={isMissing ? "This thread was not found" : "The thread could not be loaded"}
        description={isMissing ? "The link may be wrong or incomplete." : describeError(known)}
        requestId={known.requestId}
        onRetry={isMissing ? undefined : () => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <Loading label="Loading the thread">
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </Loading>
  );
}

function Details({ thread }: { thread: ThreadDetails }) {
  const { pagePath } = useOrganization();
  const [scoringRunId, setScoringRunId] = useState<string | null>(null);
  const title = threadTitle(thread);
  usePageTitle(title);
  const { community, posted_at: postedAt } = thread;
  const facts = [
    community && `r/${community}`,
    postedAt ? `Posted ${formatAge(postedAt)}` : "Date unknown",
  ];
  return (
    <>
      <Breadcrumbs
        parents={[{ label: "Opportunities", href: pagePath("/opportunities") }]}
        current={title}
      />
      <PageHeader
        title={title}
        description={facts.filter(Boolean).join(" · ")}
        actions={
          <>
            <OpenOnReddit url={thread.url} />
            {thread.status !== "dismissed" && (
              <Link href={pagePath(`/replies/${thread.id}`)} className={buttonClass()}>
                Write a reply
              </Link>
            )}
            <ThreadActions thread={thread} />
          </>
        }
      />
      <div className="flex flex-col gap-4">
        {thread.status === "dismissed" && <Dismissed thread={thread} />}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <ScoreCard score={thread.score} runId={scoringRunId} />
          <Facts thread={thread} />
        </div>
        {thread.google_position_checked_at !== null && (
          <Card
            title="Position on Google"
            description="Measured in ordinary searches, in the United States and in English."
          >
            <GooglePosition thread={thread} />
            <PositionHistory findings={thread.found_by} />
          </Card>
        )}
        <ThreadTextCard thread={thread} onSaved={setScoringRunId} />
      </div>
    </>
  );
}

/** The address comes from our own server, which builds it from the thread's id. */
function OpenOnReddit({ url }: { url: string }) {
  if (!url.startsWith("https://")) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClass({ variant: "secondary" })}
    >
      Open on Reddit
      <ExternalLink aria-hidden className="size-4" />
      <span className="sr-only">(new tab)</span>
    </a>
  );
}

function Dismissed({ thread }: { thread: ThreadDetails }) {
  const restore = useChangeStatus(thread);
  const canSort = useCanSort();
  return (
    <Attention>
      <p>This thread was dismissed. Its text was deleted, and it stays out of your lists.</p>
      {canSort && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            loading={restore.isPending}
            onClick={() => restore.mutate("new")}
          >
            Restore
          </Button>
        </div>
      )}
    </Attention>
  );
}

const STATUSES = { new: "New", saved: "Saved", dismissed: "Dismissed" };

function Facts({ thread }: { thread: ThreadDetails }) {
  const recent = thread.found_by.filter(({ feed }) => feed === "fresh");
  return (
    <Card title="Details">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3">
        <Fact name="Status">
          <Badge tone={thread.status === "saved" ? "success" : "neutral"}>
            {STATUSES[thread.status]}
          </Badge>
        </Fact>
        <Fact name="Assigned to">{thread.assignee?.name ?? "Nobody"}</Fact>
        <Fact name="Subreddit">{thread.community ? `r/${thread.community}` : "Unknown"}</Fact>
        <Fact name="Posted">
          {thread.posted_at ? `Around ${formatDate(thread.posted_at)}` : "Unknown"}
        </Fact>
        <Fact name="First found">{formatDate(thread.first_seen_at)}</Fact>
        {thread.feeds.includes("added") && <Fact name="Added">By link</Fact>}
        {recent.length > 0 && (
          <Fact name="Recent posts for">{recent.map(({ query }) => query).join(", ")}</Fact>
        )}
        <Fact name="Google’s summary">{thread.snippet ?? "None yet"}</Fact>
      </dl>
    </Card>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted">{name}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}
