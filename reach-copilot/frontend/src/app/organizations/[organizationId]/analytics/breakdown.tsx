"use client";

import clsx from "clsx";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { LoadProblem } from "@/components/load-problem";
import { Pager } from "@/components/pager";
import { LABELS } from "@/components/results/wording";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  countsOf,
  figureOf,
  formatValue,
  PAGE_SIZE,
  useBreakdown,
  type BreakdownBy,
  type Definition,
  type Definitions,
  type Figure,
  type FigureName,
  type Sort,
} from "./analytics-api";
import type { Period } from "./period";

const GROUPS = [
  { value: "community", label: "Subreddit" },
  { value: "keyword", label: "Keyword" },
  { value: "publisher", label: "Publisher" },
] as const;

const SETS = [
  { value: "work", label: "Finding to publishing" },
  { value: "results", label: "Visits and leads" },
] as const;
type FigureSet = (typeof SETS)[number]["value"];

const COLUMNS: Record<FigureSet, FigureName[]> = {
  work: [
    "discovery_volume",
    "opportunity_conversion",
    "approval_rate",
    "publishing_rate",
    "reply_survival",
    "upvotes",
  ],
  results: [
    "visits_measured",
    "visits_attributed",
    "visits_estimated",
    "leads_measured",
    "leads_attributed",
    "conversion_rate",
  ],
};
const NOT_BY_PUBLISHER: FigureName[] = ["discovery_volume", "opportunity_conversion"];

const HINTS: Record<BreakdownBy, string> = {
  community: "One line for each subreddit in which something happened.",
  keyword:
    "A keyword is a search that found the thread. A thread counts under each search that found it, so these lines overlap and do not add up to the total.",
  publisher:
    "The person who posts the reply. Threads are found before anybody is chosen to reply, so what was found is not split by publisher.",
};

const columnsOf = (by: BreakdownBy, set: FigureSet) =>
  COLUMNS[set].filter((name) => by !== "publisher" || !NOT_BY_PUBLISHER.includes(name));

export function Breakdown({ definitions, period }: { definitions: Definitions; period: Period }) {
  const [by, setBy] = useState<BreakdownBy>("community");
  const [set, setSet] = useState<FigureSet>("work");
  const [sort, setSort] = useState<Sort>({ by: "discovery_volume", descending: true });
  // Another period starts from its first page.
  const [place, setPlace] = useState({ period, page: 1 });
  const samePeriod =
    place.period.firstDay === period.firstDay && place.period.lastDay === period.lastDay;
  const page = samePeriod ? place.page : 1;
  const goTo = (next: number) => setPlace({ period, page: next });
  const query = useBreakdown(period, by, sort, page);
  const { data } = query;
  const columns = columnsOf(by, set);

  function show(nextBy: BreakdownBy, nextSet: FigureSet) {
    setBy(nextBy);
    setSet(nextSet);
    setSort({ by: columnsOf(nextBy, nextSet)[0], descending: true });
    goTo(1);
  }

  function sortBy(column: FigureName | null) {
    // Names start with A, numbers with the highest.
    const descending = sort.by === column ? !sort.descending : column !== null;
    setSort({ by: column, descending });
    goTo(1);
  }

  return (
    <Card title="Breakdown" description={HINTS[by]}>
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="sm:w-44">
          <FormField label="Split by">
            <Select options={GROUPS} value={by} onValueChange={(value) => show(value, set)} />
          </FormField>
        </div>
        <div className="sm:w-56">
          <FormField label="Figures">
            <Select options={SETS} value={set} onValueChange={(value) => show(by, value)} />
          </FormField>
        </div>
      </div>
      {!data && query.error ? (
        <LoadProblem title="The breakdown could not be loaded" query={query} />
      ) : !data ? (
        <Loading label="Loading the breakdown">
          <Skeleton className="h-48 w-full" />
        </Loading>
      ) : data.total === 0 ? (
        <EmptyState
          titleAs="h3"
          title="Nothing to split"
          description="Nothing in this period belongs to any of these."
        />
      ) : (
        <div
          aria-busy={query.isPlaceholderData || undefined}
          className={clsx("transition-opacity", query.isPlaceholderData && "opacity-50")}
        >
          <Table label={`Figures by ${by === "community" ? "subreddit" : by}`}>
            <TableHead>
              <TableRow>
                <SortableHeader column={null} sort={sort} onSort={sortBy}>
                  {GROUPS.find(({ value }) => value === by)!.label}
                </SortableHeader>
                {columns.map((name) => (
                  <SortableHeader key={name} column={name} sort={sort} onSort={sortBy}>
                    {definitions[name].title}
                  </SortableHeader>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {data.items.map(({ key, name, figures }) => (
                <TableRow key={key ?? "none"}>
                  <TableHeader scope="row" className="max-w-64 align-top whitespace-normal wrap-anywhere">
                    {by === "community" && key !== null ? `r/${name}` : name}
                  </TableHeader>
                  {columns.map((column) => (
                    <TableCell key={column} className="align-top whitespace-nowrap">
                      <Value definition={definitions[column]} figure={figureOf(figures, column)} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Pager
        label="Pages of the breakdown"
        page={page}
        pageSize={PAGE_SIZE}
        total={data?.total ?? 0}
        onChange={goTo}
      />
      <p className="text-small text-muted">
        {columns.map((name) => `${definitions[name].title}: ${LABELS[definitions[name].label].name.toLowerCase()}`).join(". ")}
        . “No data” does not mean 0.
      </p>
    </Card>
  );
}

function Value({ definition, figure }: { definition: Definition; figure: Figure }) {
  const counts = figure.numerator || figure.denominator ? countsOf(figure) : null;
  return (
    <>
      {figure.value === null ? (
        <span className="text-muted">
          No data
          {figure.reason && (
            <span className="block min-w-40 text-small whitespace-normal">{figure.reason}</span>
          )}
        </span>
      ) : (
        formatValue(figure.value, definition.kind)
      )}
      {counts && <span className="block text-small text-muted">{counts}</span>}
      {Boolean(figure.never_checked) && (
        <span className="block text-small text-muted">{figure.never_checked} never checked</span>
      )}
    </>
  );
}

function SortableHeader({
  column,
  sort,
  onSort,
  children,
}: {
  column: FigureName | null;
  sort: Sort;
  onSort: (column: FigureName | null) => void;
  children: ReactNode;
}) {
  const isSorted = sort.by === column;
  const Arrow = sort.descending ? ArrowDown : ArrowUp;
  return (
    <TableHeader aria-sort={isSorted ? (sort.descending ? "descending" : "ascending") : undefined}>
      <button
        type="button"
        onClick={() => onSort(column)}
        className={clsx(
          "focus-ring inline-flex items-center gap-1 rounded-small hover:text-ink",
          isSorted && "text-ink",
        )}
      >
        {children}
        {isSorted && <Arrow aria-hidden className="size-3.5" />}
      </button>
    </TableHeader>
  );
}
