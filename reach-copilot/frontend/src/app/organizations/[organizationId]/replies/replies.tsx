"use client";

import { SquarePen } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/pager";
import { chosenOption, type Filter } from "@/components/threads/thread-filters";
import { SearchField } from "@/components/threads/thread-list";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAnnounceResults } from "@/lib/announce";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { useAddressQuery } from "@/lib/use-address-query";
import { NoAccess } from "./no-access";
import {
  PAGE_SIZE,
  QUEUE_PAGE_SIZE,
  STATES,
  useApprovalQueue,
  useReplies,
  type ReplySummary,
} from "./reply-api";
import { STATE_WORDS } from "./wording";

export function Replies() {
  const { can } = useOrganization();
  return (
    <>
      <PageHeader
        title="Reply Studio"
        description="Threads your team is preparing a reply for. A person always posts the reply."
      />
      {can("view_work") ? (
        <div className="flex flex-col gap-6">
          {can("approve_drafts") && <ApprovalQueue />}
          <ReplyList />
        </div>
      ) : (
        <NoAccess />
      )}
    </>
  );
}

/** What waits for this person's decision. Not shown while nothing does. */
function ApprovalQueue() {
  const { pagePath } = useOrganization();
  const [page, setPage] = useState(1);
  const { data, error } = useApprovalQueue(page);
  if (error && !data) {
    return (
      <Notice tone="danger">
        The replies waiting for approval could not be loaded. {describeError(error as ApiError)}
      </Notice>
    );
  }
  if (!data || data.total === 0) return null;
  return (
    <Card title={`Waiting for your approval (${data.total})`}>
      <ul className="flex flex-col divide-y divide-line">
        {data.items.map((item) => (
          <li key={item.id} className="py-3 first:pt-0 last:pb-0">
            <Link
              href={pagePath(`/replies/${item.thread_id}`)}
              className={`${linkClass} wrap-anywhere`}
            >
              {item.thread_title ?? "Thread without a title"}
            </Link>
            <p className="text-small wrap-anywhere text-muted">
              {item.community && `r/${item.community}. `}Submitted by{" "}
              {item.submitted_by_email ?? "a deleted account"} on {formatDate(item.submitted_at)}.
            </p>
          </li>
        ))}
      </ul>
      <Pager
        label="Pages of replies waiting for approval"
        page={page}
        pageSize={QUEUE_PAGE_SIZE}
        total={data.total}
        onChange={setPage}
      />
    </Card>
  );
}

const STATE_FILTER: Filter = {
  name: "state",
  label: "State",
  options: [
    { value: "all", label: "All", query: {} },
    ...STATES.map((state) => ({ value: state, label: STATE_WORDS[state].label, query: { state } })),
  ],
};

/** Its search, state and page live in the address bar. */
function ReplyList() {
  const { pagePath } = useOrganization();
  const { query: address, change } = useAddressQuery();
  const chosen = chosenOption(STATE_FILTER, address?.get(STATE_FILTER.name));
  const state = STATES.find((one) => one === chosen.value) ?? null;
  const search = (address?.get("q") ?? "").slice(0, 200);
  const askedPage = Number(address?.get("page"));
  const page = Number.isInteger(askedPage) && askedPage > 0 ? Math.min(askedPage, 10_000) : 1;
  const replies = useReplies(state, search, page);
  const { data, isPlaceholderData } = replies;
  useAnnounceResults(isPlaceholderData ? undefined : data?.total, search);

  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const isPastEnd = data !== undefined && !isPlaceholderData && page > lastPage;
  useEffect(() => {
    if (isPastEnd) change({ page: lastPage === 1 ? null : String(lastPage) });
  }, [isPastEnd, lastPage, change]);

  if (data?.total === 0 && !state && !search && !isPlaceholderData) {
    return (
      <EmptyState
        icon={<SquarePen aria-hidden />}
        title="No replies in progress"
        description="Open a thread worth answering and start its reply. It then appears here."
        action={
          <Link href={pagePath("/opportunities")} className={buttonClass()}>
            See opportunities
          </Link>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div role="search" className="grid gap-4 sm:grid-cols-2 lg:max-w-prose">
        <SearchField search={search} onSearch={(text) => change({ q: text || null, page: null })} />
        <FormField label={STATE_FILTER.label}>
          <Select
            options={STATE_FILTER.options}
            value={chosen.value}
            onValueChange={(value) =>
              change({ [STATE_FILTER.name]: value === "all" ? null : value, page: null })
            }
          />
        </FormField>
      </div>
      {!data ? (
        replies.error ? (
          <LoadProblem title="The replies could not be loaded" query={replies} />
        ) : (
          <ListSkeleton />
        )
      ) : data.items.length === 0 ? (
        <EmptyState title="No reply matches" description="Try another state or a shorter search." />
      ) : (
        <Table label="Replies in progress">
          <TableHead>
            <tr>
              <TableHeader>Thread</TableHeader>
              <TableHeader>State</TableHeader>
              <TableHeader>Drafts</TableHeader>
              <TableHeader>Last worked on</TableHeader>
            </tr>
          </TableHead>
          <TableBody>
            {data.items.map((item) => (
              <ReplyRow key={item.thread_id} item={item} />
            ))}
          </TableBody>
        </Table>
      )}
      <Pager
        label="Pages of replies"
        page={page}
        pageSize={PAGE_SIZE}
        total={data?.total ?? 0}
        onChange={(next) =>
          change({ page: next === 1 ? null : String(next) }, { addsToHistory: true })
        }
      />
    </div>
  );
}

function ReplyRow({ item }: { item: ReplySummary }) {
  const { pagePath } = useOrganization();
  const { label, tone } = STATE_WORDS[item.state];
  return (
    <TableRow>
      <TableCell className="min-w-56">
        <Link href={pagePath(`/replies/${item.thread_id}`)} className={`${linkClass} wrap-anywhere`}>
          {item.title ?? item.url}
        </Link>
        <p className="text-small text-muted">
          {item.community ? `r/${item.community}` : "Subreddit not known"}
        </p>
      </TableCell>
      <TableCell>
        <Badge tone={tone}>{label}</Badge>
      </TableCell>
      <TableCell>{item.drafts}</TableCell>
      <TableCell className="whitespace-nowrap">{formatDate(item.last_worked_on_at)}</TableCell>
    </TableRow>
  );
}

function ListSkeleton() {
  return (
    <Loading label="Loading replies">
      <div className="flex flex-col gap-3">
        {Array.from({ length: 5 }, (_, row) => (
          <Skeleton key={row} className="h-14 w-full" />
        ))}
      </div>
    </Loading>
  );
}
