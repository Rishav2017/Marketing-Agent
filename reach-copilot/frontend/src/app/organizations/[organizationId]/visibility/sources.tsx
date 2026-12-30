"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { explain, plural, requestId, useSources, type Slice } from "./data";
import { Pagination } from "./pagination";
import { SourceKind, SourceLink } from "./source-link";
import { longDate } from "./weeks";

const ages = [
  { value: "new", label: "New this week" },
  { value: "all", label: "New and known" },
] as const;
const kinds = [
  { value: "all", label: "Threads and pages" },
  { value: "threads", label: "Only Reddit threads" },
  { value: "pages", label: "Only other pages" },
] as const;

/** Give it a key of its slice, so it starts again on the first page. */
export function Sources({ slice, firstWeek }: { slice: Slice; firstWeek: boolean }) {
  const [age, setAge] = useState<(typeof ages)[number]["value"]>("new");
  const [kind, setKind] = useState<(typeof kinds)[number]["value"]>("all");
  const [page, setPage] = useState(1);
  const { data, error, refetch, isFetching } = useSources(
    slice,
    {
      new: age === "new" ? true : undefined,
      threads: kind === "all" ? undefined : kind === "threads",
    },
    page,
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-3">
        <div className="w-48">
          <Select
            aria-label="New or known"
            options={ages}
            value={age}
            onValueChange={(value) => {
              setAge(value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-52">
          <Select
            aria-label="Kind of source"
            options={kinds}
            value={kind}
            onValueChange={(value) => {
              setKind(value);
              setPage(1);
            }}
          />
        </div>
      </div>
      <p className="text-small text-muted">
        New means this engine had not cited it in an earlier check.
        {firstWeek && " This is the first check shown, so most or all sources count as new."}
      </p>
      {data ? (
        data.items.length === 0 ? (
          <EmptyState
            title="No sources"
            description="No source fits here. Not every engine says where an answer comes from."
          />
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line">
              {data.items.map((source) => (
                <li key={source.url} className="flex flex-col items-start gap-1.5 py-3">
                  <SourceLink source={source} />
                  <p className="flex flex-wrap items-center gap-2 text-small text-muted">
                    <SourceKind source={source} />
                    {source.first_week === slice.week ? (
                      <Badge tone="warning">New</Badge>
                    ) : (
                      <span>First cited in the week of {longDate(source.first_week)}</span>
                    )}
                    <span>Cited in {plural(source.answers, "answer")}</span>
                  </p>
                </li>
              ))}
            </ul>
            <Pagination
              label="Pages of sources"
              page={page}
              total={data.total}
              onChange={setPage}
            />
          </>
        )
      ) : error ? (
        <ErrorState
          title="The sources could not be loaded"
          description={explain(error)}
          requestId={requestId(error)}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : (
        <Loading label="Loading sources">
          <div className="flex flex-col gap-3">
            {[1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-12 w-full" />
            ))}
          </div>
        </Loading>
      )}
    </div>
  );
}
