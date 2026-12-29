"use client";

import { ScrollText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/pager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAnnounceResults } from "@/lib/announce";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { NoAccess } from "./no-access";
import { PAGE_SIZE, useSubreddits, type SubredditSummary } from "./policy-api";
import { CHOICES } from "./wording";

export function Policies() {
  const { can } = useOrganization();
  return (
    <>
      <PageHeader
        title="Subreddit rules"
        description="Nothing can be drafted for a subreddit until an Owner or an Admin confirms its policy."
        actions={can("view_work") && <OpenSubreddit />}
      />
      {can("view_work") ? <SubredditList /> : <NoAccess />}
    </>
  );
}

function SubredditList() {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const { data, error, isPending, isPlaceholderData, isFetching, refetch } = useSubreddits(
    search,
    page,
  );
  useAnnounceResults(isPlaceholderData ? undefined : data?.total, search);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  if (isPending) return <ListSkeleton />;
  if (error && !data) {
    return (
      <ErrorState
        title="The subreddits could not be loaded"
        description={describeError(error as ApiError)}
        requestId={(error as ApiError).requestId}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  if (data.total === 0 && !search && !typed) {
    return (
      <EmptyState
        icon={<ScrollText aria-hidden />}
        title="No subreddits yet"
        description="Subreddits from your company profile appear here. You can also open any other subreddit to paste its rules."
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-form">
        <FormField label="Search subreddits">
          <Input
            type="search"
            maxLength={100}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </FormField>
      </div>
      {data.items.length === 0 ? (
        <EmptyState title="No subreddit matches" description="Try a shorter part of its name." />
      ) : (
        <Table label="Subreddits and their policies">
          <TableHead>
            <tr>
              <TableHeader>Subreddit</TableHeader>
              <TableHeader>Policy</TableHeader>
              <TableHeader>What it allows now</TableHeader>
              <TableHeader>Last reviewed</TableHeader>
              <TableHeader>Re-check due</TableHeader>
            </tr>
          </TableHead>
          <TableBody>
            {data.items.map((item) => (
              <SubredditRow key={item.subreddit} item={item} />
            ))}
          </TableBody>
        </Table>
      )}
      <Pager
        label="Pages of subreddits"
        page={page}
        pageSize={PAGE_SIZE}
        total={data.total}
        onChange={setPage}
      />
    </div>
  );
}

const states = {
  none: { label: "No policy", tone: "warning" },
  proposed: { label: "Not confirmed", tone: "warning" },
  confirmed: { label: "Confirmed", tone: "success" },
  recheck_due: { label: "Re-check due", tone: "warning" },
} as const;

const proposals = {
  pending: "The AI is reading rules",
  ready: "Waiting for review",
  failed: "To be written by hand",
};

function SubredditRow({ item }: { item: SubredditSummary }) {
  const { pagePath } = useOrganization();
  const state = states[item.state];
  return (
    <TableRow>
      <TableCell>
        <Link href={pagePath(`/policies/${item.subreddit}`)} className={linkClass}>
          r/{item.subreddit}
        </Link>
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          <Badge tone={state.tone}>{state.label}</Badge>
          {item.open_proposal && <Badge tone="accent">{proposals[item.open_proposal.status]}</Badge>}
        </div>
      </TableCell>
      <TableCell>
        <Allows item={item} />
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {item.last_reviewed_at ? formatDate(item.last_reviewed_at) : "Never"}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {item.recheck_due_at ? formatDate(item.recheck_due_at) : "Not yet confirmed"}
      </TableCell>
    </TableRow>
  );
}

const writing = {
  allowed: "AI drafts allowed",
  banned: "AI writing banned: a person must write",
  unclear: "AI writing unclear: a person must write",
};

function Allows({ item: { outcome, ai_content: aiContent } }: { item: SubredditSummary }) {
  if (!outcome || !aiContent) return <span>Nothing can be drafted</span>;
  const { label, tone } = CHOICES.outcome[outcome];
  return (
    <div className="flex flex-col items-start gap-1">
      <Badge tone={tone}>{label}</Badge>
      <span className="text-small text-muted">
        {outcome === "skip" ? "No replies" : writing[aiContent]}
      </span>
    </div>
  );
}

/** Accepts a name, r/name or a link. The server has the last word on what is a subreddit. */
function readName(text: string) {
  const match =
    /^(?:https?:\/\/)?(?:(?:[a-z-]+\.)?reddit\.com)?\/?(?:r\/)?(\w{2,21})(?:[/?#].*)?$/i.exec(
      text.trim(),
    );
  return match?.[1]?.toLowerCase();
}

function OpenSubreddit() {
  const { pagePath } = useOrganization();
  const router = useRouter();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string>();

  function open(event: FormEvent) {
    event.preventDefault();
    const found = readName(name);
    if (found) router.push(pagePath(`/policies/${found}`));
    else setProblem("Enter a subreddit name, such as r/SaaS.");
  }

  return (
    <Dialog
      trigger={<Button variant="secondary">Open a subreddit</Button>}
      title="Open a subreddit"
      description="See its policy or paste its rules."
    >
      <form noValidate onSubmit={open} className="flex flex-col gap-4">
        <FormField label="Subreddit" hint="A name such as r/SaaS, or its link." error={problem}>
          <Input
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(undefined);
            }}
          />
        </FormField>
        <div className="flex justify-end">
          <Button type="submit">Open</Button>
        </div>
      </form>
    </Dialog>
  );
}

function ListSkeleton() {
  return (
    <Loading label="Loading subreddits">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-control w-full max-w-form" />
        {Array.from({ length: 5 }, (_, row) => (
          <Skeleton key={row} className="h-12 w-full" />
        ))}
      </div>
    </Loading>
  );
}
