"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { ReplyResults } from "@/components/results/reply-results";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { PositionHistory } from "@/components/threads/position-history";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiError } from "@/lib/api/client";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { usePageTitle } from "@/lib/page-title";
import { NoAccess } from "../../replies/no-access";
import { usePublishedReply, type Check, type PublishedDetails } from "../published-api";
import { replyTitle, STATUS_WORDS } from "../wording";
import { CheckDialog } from "./check-dialog";

export function PublishedReply({ id }: { id: string }) {
  const { can } = useOrganization();
  if (can("view_work")) return <Loaded id={id} />;
  return (
    <>
      <PageHeader title="Published reply" />
      <NoAccess />
    </>
  );
}

function Loaded({ id }: { id: string }) {
  const query = usePublishedReply(id);
  if (query.data) return <Details reply={query.data} />;
  if (query.error) {
    // An id that is not one is refused as invalid. To a person that is the same.
    const { status } = query.error as ApiError;
    if (status === 404 || status === 422) {
      return (
        <ErrorState
          titleAs="h1"
          title="This published reply was not found"
          description="The link may be wrong or incomplete."
        />
      );
    }
    return (
      <LoadProblem titleAs="h1" title="The published reply could not be loaded" query={query} />
    );
  }
  return (
    <Loading label="Loading the published reply">
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </Loading>
  );
}

function Details({ reply }: { reply: PublishedDetails }) {
  const { can, pagePath } = useOrganization();
  const [checking, setChecking] = useState(false);
  const title = replyTitle(reply);
  usePageTitle(`Published: ${title}`);
  const facts = [
    reply.community && `r/${reply.community}`,
    `Published on ${formatDate(reply.published_at)} by ${reply.poster_name} (u/${reply.reddit_username})`,
  ];
  return (
    <>
      <Breadcrumbs
        parents={[{ label: "Published Replies", href: pagePath("/published") }]}
        current={title}
      />
      <PageHeader
        title={title}
        description={facts.filter(Boolean).join(" · ")}
        actions={
          <>
            <OpenOnReddit url={reply.url} />
            {can("publish_replies") && (
              <Button onClick={() => setChecking(true)}>Update status</Button>
            )}
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <Now reply={reply} />
          <Text reply={reply} />
        </div>
        <ReplyResults publishedReplyId={reply.id} />
        <Card
          title="Position on Google"
          description="Where the thread stands. Measured weekly in ordinary searches, in the United States and in English."
        >
          {reply.google_position_checked_at === null ? (
            <p className="text-muted">
              Not checked. None of your Google searches has found this thread yet.
            </p>
          ) : (
            <PositionHistory findings={reply.positions} />
          )}
        </Card>
        <Card title="Check history" description="Everything your team saw, newest first.">
          <History checks={reply.checks} />
        </Card>
      </div>
      {checking && <CheckDialog reply={reply} onClose={() => setChecking(false)} />}
    </>
  );
}

/** The address comes from our own server, which builds it from the ids of thread and reply. */
function OpenOnReddit({ url }: { url: string }) {
  if (!url.startsWith("https://")) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClass({ variant: "secondary" })}
    >
      Open the reply
      <ExternalLink aria-hidden className="size-4" />
      <span className="sr-only">(new tab)</span>
    </a>
  );
}

function Now({ reply }: { reply: PublishedDetails }) {
  const { label, tone } = STATUS_WORDS[reply.status];
  const byHand = (at: string | null) => at && `Entered by hand, seen on ${formatDate(at)}`;
  return (
    <Card title="Now">
      <dl className="grid gap-4 sm:grid-cols-3">
        <Fact name="Status" note={byHand(reply.status_checked_at) ?? "Nobody has looked yet"}>
          <Badge tone={tone}>{label}</Badge>
        </Fact>
        <Fact name="Upvotes" note={byHand(reply.upvotes_checked_at)}>
          {reply.upvotes?.toLocaleString("en") ?? "Not entered"}
        </Fact>
        <Fact
          name="Google position"
          note={
            reply.google_position_checked_at &&
            `Measured on ${formatDate(reply.google_position_checked_at)}`
          }
        >
          {reply.google_position_checked_at === null
            ? "Not checked"
            : (reply.google_position ?? "Not on page one")}
        </Fact>
      </dl>
    </Card>
  );
}

function Fact({
  name,
  note,
  children,
}: {
  name: string;
  note: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-small text-muted">{name}</dt>
      <dd className="flex flex-col items-start gap-1">
        <span className="text-heading font-semibold">{children}</span>
        {note && <span className="text-small text-muted">{note}</span>}
      </dd>
    </div>
  );
}

function Text({ reply }: { reply: PublishedDetails }) {
  const { pagePath } = useOrganization();
  return (
    <Card
      title="Reply"
      description={reply.mentions_product ? "Names your product." : "Does not name your product."}
    >
      {reply.text === null ? (
        <p className="text-muted">
          Its text repeated the thread, whose text was deleted before the reply was recorded.
        </p>
      ) : (
        <p className="wrap-anywhere whitespace-pre-wrap">{reply.text}</p>
      )}
      {reply.thread_id && (
        <p>
          <Link href={pagePath(`/opportunities/${reply.thread_id}`)} className={linkClass}>
            See the thread
          </Link>
        </p>
      )}
    </Card>
  );
}

function History({ checks }: { checks: Check[] }) {
  if (checks.length === 0) return <p className="text-muted">Nobody has looked at this reply yet.</p>;
  return (
    <Table label="Check history">
      <TableHead>
        <tr>
          <TableHeader>Seen on</TableHeader>
          <TableHeader>Status</TableHeader>
          <TableHeader>Upvotes</TableHeader>
          <TableHeader>Entered by</TableHeader>
        </tr>
      </TableHead>
      <TableBody>
        {checks.map((check) => (
          <TableRow key={check.id}>
            <TableCell className="whitespace-nowrap">{formatDate(check.checked_at)}</TableCell>
            <TableCell>{STATUS_WORDS[check.status].label}</TableCell>
            <TableCell>
              {check.upvotes?.toLocaleString("en") ?? (
                <span className="whitespace-nowrap text-muted">Not entered</span>
              )}
            </TableCell>
            <TableCell className="min-w-48 wrap-anywhere">
              {check.checked_by_email ?? "Someone who left"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
