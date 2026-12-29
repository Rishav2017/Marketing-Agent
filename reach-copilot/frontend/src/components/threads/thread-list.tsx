"use client";

import clsx from "clsx";
import { Lock, SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Pager } from "@/components/pager";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useAddressQuery } from "@/lib/use-address-query";
import { PAGE_SIZE, useThreads, type ThreadQuery } from "./thread-api";
import { chosenOption, type Filter } from "./thread-filters";
import { ThreadRow, type PositionDisplay } from "./thread-row";

const TYPING_PAUSE_MS = 300;

interface ThreadListProps {
  /** Names the list for screen readers, such as "Opportunities". */
  label: string;
  /** What every request of this list asks for. */
  only?: ThreadQuery;
  /** Always in view, next to the search. */
  mainFilters: readonly Filter[];
  /** Behind the Filters button. */
  moreFilters: readonly Filter[];
  position: PositionDisplay;
  /** Shown when there is nothing without any filter chosen. */
  empty: { title: string; description: ReactNode };
}

/** A list of threads. Its search, filters, order and page live in the address bar. */
export function ThreadList({
  label,
  only,
  mainFilters,
  moreFilters,
  position,
  empty,
}: ThreadListProps) {
  const { query: address, change } = useAddressQuery();
  const summary = useRef<HTMLParagraphElement>(null);
  const filters = [...mainFilters, ...moreFilters];
  const asked = (filter: Filter) => chosenOption(filter, address?.get(filter.name));
  const isChanged = (filter: Filter) => asked(filter) !== filter.options[0];
  const search = address?.get("q") ?? "";
  const askedPage = Number(address?.get("page"));
  const page = Number.isInteger(askedPage) && askedPage > 0 ? Math.min(askedPage, 10_000) : 1;

  const query: ThreadQuery = Object.assign({}, ...filters.map((filter) => asked(filter).query), only);
  if (search) query.search = search;
  const { data, error, isFetching, isPlaceholderData, refetch } = useThreads(query, page);
  const total = data?.total ?? 0;
  const narrowing = filters.filter(({ name }) => name !== "sort");
  const narrows = search !== "" || narrowing.some(isChanged);

  // Dismissing the last thread of the last page leaves that page empty.
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const isPastEnd = data !== undefined && !isPlaceholderData && page > lastPage;
  useEffect(() => {
    if (isPastEnd) change({ page: lastPage === 1 ? null : String(lastPage) });
  }, [isPastEnd, lastPage, change]);

  // A thread that leaves the list takes the keyboard focus with it.
  const hasChanged = useRef(false);
  useEffect(() => {
    if (hasChanged.current && document.activeElement === document.body) summary.current?.focus();
    hasChanged.current = false;
  }, [data]);

  function clear() {
    const names = ["q", "page", ...narrowing.map(({ name }) => name)];
    change(Object.fromEntries(names.map((name) => [name, null])));
    summary.current?.focus();
  }

  return (
    <section aria-label={label} className="flex flex-col gap-4">
      <Controls
        search={search}
        mainFilters={mainFilters}
        moreFilters={moreFilters}
        chosen={(filter) => asked(filter).value}
        changedCount={moreFilters.filter(isChanged).length}
        onSearch={(text) => change({ q: text || null, page: null })}
        onFilter={(filter, value) =>
          change({ [filter.name]: value === filter.options[0].value ? null : value, page: null })
        }
      />
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <p
          ref={summary}
          tabIndex={-1}
          aria-live="polite"
          className="focus-ring rounded-small text-small text-muted"
        >
          {data && `${total.toLocaleString("en")} ${total === 1 ? "thread" : "threads"}`}
        </p>
        {narrows && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear search and filters
          </Button>
        )}
      </div>
      {!data && error ? (
        <ErrorState
          title="The threads could not be loaded"
          description={describeError(error as ApiError)}
          requestId={(error as ApiError).requestId}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : !data ? (
        <Loading label="Loading threads">
          <div className="flex flex-col gap-3">
            {Array.from({ length: 5 }, (_, row) => (
              <Skeleton key={row} className="h-24 w-full" />
            ))}
          </div>
        </Loading>
      ) : data.items.length > 0 ? (
        <ul
          aria-label={label}
          aria-busy={isPlaceholderData || undefined}
          className={clsx(
            "divide-y divide-line rounded-card border border-line bg-surface transition-opacity",
            isPlaceholderData && "opacity-50",
          )}
        >
          {data.items.map((thread) => (
            <ThreadRow
              key={thread.id}
              thread={thread}
              position={position}
              onStatusChanged={() => (hasChanged.current = true)}
            />
          ))}
        </ul>
      ) : narrows ? (
        <EmptyState title="No thread matches" description="Change the search or the filters." />
      ) : (
        <EmptyState title={empty.title} description={empty.description} />
      )}
      <Pager
        label={`Pages of ${label.toLowerCase()}`}
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        onChange={(next) => {
          change({ page: next === 1 ? null : String(next) }, { addsToHistory: true });
          summary.current?.focus();
        }}
      />
    </section>
  );
}

interface ControlsProps {
  search: string;
  mainFilters: readonly Filter[];
  moreFilters: readonly Filter[];
  chosen: (filter: Filter) => string;
  changedCount: number;
  onSearch: (text: string) => void;
  onFilter: (filter: Filter, value: string) => void;
}

function Controls({
  search,
  mainFilters,
  moreFilters,
  chosen,
  changedCount,
  onSearch,
  onFilter,
}: ControlsProps) {
  const moreId = useId();
  const [showsMore, setShowsMore] = useState(false);
  const picker = (filter: Filter) => (
    <FormField key={filter.name} label={filter.label}>
      <Select
        options={filter.options}
        value={chosen(filter)}
        onValueChange={(value) => onFilter(filter, value)}
      />
    </FormField>
  );
  return (
    <div role="search" className="flex flex-col gap-4">
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SearchField search={search} onSearch={onSearch} />
        {mainFilters.map(picker)}
        <div>
          <Button
            variant="secondary"
            aria-expanded={showsMore}
            aria-controls={showsMore ? moreId : undefined}
            onClick={() => setShowsMore(!showsMore)}
          >
            <SlidersHorizontal aria-hidden className="size-4" />
            {changedCount > 0 ? `Filters (${changedCount})` : "Filters"}
          </Button>
        </div>
      </div>
      {showsMore && (
        <div id={moreId} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {moreFilters.map(picker)}
        </div>
      )}
    </div>
  );
}

/** Follows the address, for example after the back button, but never overwrites newer typing. */
export function SearchField({ search, onSearch }: { search: string; onSearch: (text: string) => void }) {
  const [typed, setTyped] = useState(search);
  const [sent, setSent] = useState(search);
  const [seen, setSeen] = useState(search);
  if (search !== seen) {
    setSeen(search);
    if (search !== sent) {
      setTyped(search);
      setSent(search);
    }
  }
  useEffect(() => {
    const text = typed.trim();
    if (text === sent) return;
    const timer = setTimeout(() => {
      setSent(text);
      onSearch(text);
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  });
  return (
    <FormField label="Search">
      <Input
        type="search"
        maxLength={200}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
    </FormField>
  );
}

export function NoThreadAccess() {
  return (
    <EmptyState
      icon={<Lock aria-hidden />}
      title="Your role cannot see threads"
      description="Ask an Owner or an Admin of this organization to change your role."
    />
  );
}
