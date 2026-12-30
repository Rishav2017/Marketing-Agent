"use client";

import clsx from "clsx";
import { Send, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/pager";
import { SearchField } from "@/components/threads/thread-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { buttonClass } from "@/components/ui/button-class";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { linkClass } from "@/components/ui/link-class";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { useAddressQuery } from "@/lib/use-address-query";
import { NoAccess } from "../replies/no-access";
import {
  PAGE_SIZE,
  usePublishedFilters,
  usePublishedReplies,
  type PublishedStatus,
  type PublishedSummary,
} from "./published-api";
import { replyTitle, STATUS_WORDS } from "./wording";

export function PublishedReplies() {
  const { can, pagePath } = useOrganization();
  return (
    <>
      <PageHeader
        title="Published Replies"
        description="Your team enters the status and upvotes by hand, after looking on Reddit. Google positions are measured weekly."
        actions={
          <>
            {can("view_work") && (
              <Link
                href={pagePath("/published/style-examples")}
                className={buttonClass({ variant: "secondary" })}
              >
                Style examples
              </Link>
            )}
            {(can("publish_replies") || can("view_analytics")) && (
              <Link href={pagePath("/published/results")} className={buttonClass()}>
                Visits and leads
              </Link>
            )}
          </>
        }
      />
      {can("view_work") ? <PublishedList /> : <NoAccess />}
    </>
  );
}

const ANY = "any";
const STATUS_OPTIONS = [
  { value: ANY, label: "Any status" },
  ...Object.entries(STATUS_WORDS).map(([value, { label }]) => ({ value, label })),
];
const SORT_OPTIONS = [
  { value: "published", label: "Newest first" },
  { value: "needs_check", label: "Longest without a check" },
  { value: "upvotes", label: "Most upvotes" },
  { value: "position", label: "Best Google position" },
];
/** In the address bar, and what the backend calls them. */
const MORE = {
  subreddit: "community",
  publisher: "poster_id",
  from: "published_from",
  to: "published_to",
} as const;
type More = keyof typeof MORE;
const MORE_NAMES = Object.keys(MORE) as More[];

const DAY = /^\d{4}-\d\d-\d\d$/;
const ID = /^[0-9a-f-]{36}$/i;

/** The address can hold anything, and what the backend would refuse is left out. */
function useAsked() {
  const { query: address, change } = useAddressQuery();
  const read = (name: string, allowed: (value: string) => boolean) => {
    const value = address?.get(name);
    return value && allowed(value) ? value : null;
  };
  const isDay = (value: string) => DAY.test(value) && !Number.isNaN(Date.parse(value));
  const isOption = (options: { value: string }[]) => (value: string) =>
    options.some((option) => option.value === value);
  const page = Number(address?.get("page"));
  return {
    change,
    page: Number.isInteger(page) && page > 0 ? Math.min(page, 10_000) : 1,
    search: (address?.get("q") ?? "").slice(0, 200),
    status: read("status", isOption(STATUS_OPTIONS.slice(1))) as PublishedStatus | null,
    sort: read("sort", isOption(SORT_OPTIONS)) ?? SORT_OPTIONS[0].value,
    more: {
      subreddit: read("subreddit", (value) => /^\w{2,21}$/.test(value)),
      publisher: read("publisher", (value) => ID.test(value)),
      from: read("from", isDay),
      to: read("to", isDay),
    } satisfies Record<More, string | null>,
  };
}

type Asked = ReturnType<typeof useAsked>;

function PublishedList() {
  const { pagePath } = useOrganization();
  const asked = useAsked();
  const { change, page, search, status, sort, more } = asked;
  const summary = useRef<HTMLParagraphElement>(null);
  const replies = usePublishedReplies(
    {
      search: search || null,
      status,
      sort,
      ...Object.fromEntries(MORE_NAMES.map((name) => [MORE[name], more[name]])),
    },
    page,
  );
  const { data, isPlaceholderData } = replies;
  const narrows = Boolean(search || status || MORE_NAMES.some((name) => more[name]));

  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const isPastEnd = data !== undefined && !isPlaceholderData && page > lastPage;
  useEffect(() => {
    if (isPastEnd) change({ page: lastPage === 1 ? null : String(lastPage) });
  }, [isPastEnd, lastPage, change]);

  if (data?.total === 0 && !narrows && !isPlaceholderData) {
    return (
      <EmptyState
        icon={<Send aria-hidden />}
        title="No published replies yet"
        description="When someone posts an approved reply and marks it as published, it appears here."
        action={
          <Link href={pagePath("/replies")} className={buttonClass()}>
            Open Reply Studio
          </Link>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Controls asked={asked} />
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <p
          ref={summary}
          tabIndex={-1}
          aria-live="polite"
          className="focus-ring rounded-small text-small text-muted"
        >
          {data && `${data.total.toLocaleString("en")} ${data.total === 1 ? "reply" : "replies"}`}
        </p>
        {narrows && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              const names = ["q", "status", "page", ...MORE_NAMES];
              change(Object.fromEntries(names.map((name) => [name, null])));
              summary.current?.focus();
            }}
          >
            Clear search and filters
          </Button>
        )}
      </div>
      {data ? (
        data.items.length === 0 ? (
          <EmptyState title="No reply matches" description="Change the search or the filters." />
        ) : (
          <div className={clsx("transition-opacity", isPlaceholderData && "opacity-50")}>
            <RepliesTable items={data.items} />
          </div>
        )
      ) : replies.error ? (
        <LoadProblem title="The published replies could not be loaded" query={replies} />
      ) : (
        <Loading label="Loading published replies">
          <div className="flex flex-col gap-3">
            {Array.from({ length: 5 }, (_, row) => (
              <Skeleton key={row} className="h-14 w-full" />
            ))}
          </div>
        </Loading>
      )}
      <Pager
        label="Pages of published replies"
        page={page}
        pageSize={PAGE_SIZE}
        total={data?.total ?? 0}
        onChange={(next) => {
          change({ page: next === 1 ? null : String(next) }, { addsToHistory: true });
          summary.current?.focus();
        }}
      />
    </div>
  );
}

function Controls({ asked: { change, search, status, sort, more } }: { asked: Asked }) {
  const moreId = useId();
  const changed = MORE_NAMES.filter((name) => more[name]).length;
  const [showsMore, setShowsMore] = useState(changed > 0);
  const { data: filters } = usePublishedFilters();
  const set = (name: string, value: string | null) => change({ [name]: value, page: null });
  const choose = (name: string) => (value: string) => set(name, value === ANY ? null : value);

  const subreddits = (filters?.communities ?? []).map((name) => ({ value: name, label: `r/${name}` }));
  const publishers = (filters?.publishers ?? []).map(({ poster_id: value, name: label }) => ({
    value,
    label,
  }));
  return (
    <div role="search" className="flex flex-col gap-4">
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SearchField search={search} onSearch={(text) => set("q", text || null)} />
        <FormField label="Status">
          <Select options={STATUS_OPTIONS} value={status ?? ANY} onValueChange={choose("status")} />
        </FormField>
        <FormField label="Sort by">
          <Select
            options={SORT_OPTIONS}
            value={sort}
            onValueChange={(value) => set("sort", value === SORT_OPTIONS[0].value ? null : value)}
          />
        </FormField>
        <div>
          <Button
            variant="secondary"
            aria-expanded={showsMore}
            aria-controls={showsMore ? moreId : undefined}
            onClick={() => setShowsMore(!showsMore)}
          >
            <SlidersHorizontal aria-hidden className="size-4" />
            {changed > 0 ? `Filters (${changed})` : "Filters"}
          </Button>
        </div>
      </div>
      {showsMore && (
        <div id={moreId} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <FormField label="Subreddit">
            <Select
              options={[{ value: ANY, label: "Any subreddit" }, ...subreddits]}
              value={more.subreddit ?? ANY}
              onValueChange={choose("subreddit")}
            />
          </FormField>
          <FormField label="Publisher">
            <Select
              options={[{ value: ANY, label: "Anyone" }, ...publishers]}
              value={more.publisher ?? ANY}
              onValueChange={choose("publisher")}
            />
          </FormField>
          <DayField label="Published from" value={more.from} onChange={(day) => set("from", day)} />
          <DayField label="Published until" value={more.to} onChange={(day) => set("to", day)} />
        </div>
      )}
    </div>
  );
}

interface DayFieldProps {
  label: string;
  value: string | null;
  onChange: (day: string | null) => void;
}

function DayField({ label, value, onChange }: DayFieldProps) {
  return (
    <FormField label={label} hint="A whole day in UTC.">
      {/* While someone types the year, the browser reports years such as 0002. */}
      <Input
        key={value ?? ""}
        type="date"
        min="2000-01-01"
        defaultValue={value ?? ""}
        onBlur={(event) => {
          const day = event.target.value;
          if (day !== (value ?? "")) onChange(day || null);
        }}
        onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
      />
    </FormField>
  );
}

function RepliesTable({ items }: { items: PublishedSummary[] }) {
  return (
    <Table label="Published replies">
      <TableHead>
        <tr>
          <TableHeader>Thread</TableHeader>
          <TableHeader>Published</TableHeader>
          <TableHeader>Status</TableHeader>
          <TableHeader>Upvotes</TableHeader>
          <TableHeader>Google position</TableHeader>
        </tr>
      </TableHead>
      <TableBody>
        {items.map((item) => (
          <ReplyRow key={item.id} item={item} />
        ))}
      </TableBody>
    </Table>
  );
}

function ReplyRow({ item }: { item: PublishedSummary }) {
  const { pagePath } = useOrganization();
  const { label, tone } = STATUS_WORDS[item.status];
  return (
    <TableRow>
      <TableCell className="min-w-56">
        <Link href={pagePath(`/published/${item.id}`)} className={`${linkClass} wrap-anywhere`}>
          {replyTitle(item)}
        </Link>
        <p className="text-small text-muted">
          {item.community ? `r/${item.community}` : "Subreddit not known"}
        </p>
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {formatDate(item.published_at)}
        <p className="text-small text-muted">by {item.poster_name}</p>
      </TableCell>
      <TableCell className="whitespace-nowrap">
        <Badge tone={tone}>{label}</Badge>
        <Checked at={item.status_checked_at} />
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {item.upvotes === null ? (
          <span className="text-muted">Not entered</span>
        ) : (
          item.upvotes.toLocaleString("en")
        )}
        {item.upvotes !== null && <Checked at={item.upvotes_checked_at} />}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {item.google_position_checked_at === null ? (
          <span className="text-muted">Not checked</span>
        ) : (
          <>
            {item.google_position ?? "Not on page one"}
            <Checked at={item.google_position_checked_at} />
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

function Checked({ at }: { at: string | null }) {
  return (
    <p className="text-small text-muted">{at ? `Checked ${formatDate(at)}` : "Not checked yet"}</p>
  );
}
