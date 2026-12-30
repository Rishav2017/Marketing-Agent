"use client";

import { BookOpen, Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/pager";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useAnnounceResults } from "@/lib/announce";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { AddSources } from "./add-sources";
import { PAGE_SIZE, useSources, type Filters } from "./knowledge-api";
import { SourceRow } from "./source-row";
import { TrySearch } from "./try-search";
import { KINDS, STATUSES } from "./wording";

export function Knowledge() {
  const { can } = useOrganization();
  const mayManage = can("manage_knowledge");
  return (
    <>
      <PageHeader
        title="Knowledge base"
        description="What the AI may say about your product. If a fact is not here, it leaves it out."
      />
      {can("view_work") ? (
        <div className="flex flex-col gap-6">
          {mayManage ? (
            <AddSources />
          ) : (
            <p className="text-muted">
              Only an Owner or a Researcher can change the knowledge base.
            </p>
          )}
          <SourceList mayManage={mayManage} />
          <TrySearch />
        </div>
      ) : (
        <EmptyState
          icon={<Lock aria-hidden />}
          title="Your role cannot see the knowledge base"
          description="Ask an Owner or an Admin of this organization to change your role."
        />
      )}
    </>
  );
}

const NO_FILTERS: Filters = { search: "", status: "all", kind: "all" };

const statusOptions = [
  { value: "all", label: "Every status" },
  ...(["ready", "queued", "processing", "failed"] as const).map((value) => ({
    value,
    label: STATUSES[value].label,
  })),
] as const;

const kindOptions = [
  { value: "all", label: "Every kind" },
  ...(["web_page", "file", "text"] as const).map((value) => ({ value, label: KINDS[value] })),
] as const;

function SourceList({ mayManage }: { mayManage: boolean }) {
  const [typed, setTyped] = useState("");
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState(1);
  const { data, error, isPlaceholderData, isFetching, refetch } = useSources(filters, page);
  useAnnounceResults(isPlaceholderData ? undefined : data?.total, filters.search);
  const isFiltered = filters !== NO_FILTERS || typed !== "";

  function filter(change: Partial<Filters>) {
    setFilters((now) => ({ ...now, ...change }));
    setPage(1);
  }

  useEffect(() => {
    if (typed.trim() === filters.search) return;
    const timer = setTimeout(() => filter({ search: typed.trim() }), 300);
    return () => clearTimeout(timer);
  }, [typed, filters.search]);

  // Removing the last source of the last page leaves that page empty.
  const lastPage = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : page;
  if (page > lastPage) setPage(lastPage);

  return (
    <section aria-labelledby="sources" className="flex flex-col gap-4">
      <h2 id="sources" className="text-heading font-semibold">
        Sources
      </h2>
      {!data && error ? (
        <ErrorState
          title="The sources could not be loaded"
          description={describeError(error as ApiError)}
          requestId={(error as ApiError).requestId}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : !data ? (
        <Loading label="Loading sources">
          <div className="flex flex-col gap-3">
            {Array.from({ length: 4 }, (_, row) => (
              <Skeleton key={row} className="h-16 w-full" />
            ))}
          </div>
        </Loading>
      ) : data.total === 0 && !isFiltered ? (
        <EmptyState
          icon={<BookOpen aria-hidden />}
          title="No sources yet"
          description={
            mayManage
              ? "Add your website pages, product documents or answers to common questions above."
              : "Without sources, drafts cannot say anything about your product."
          }
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Search by name or address">
              <Input
                type="search"
                maxLength={200}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
            </FormField>
            <FormField label="Status">
              <Select
                options={statusOptions}
                value={filters.status}
                onValueChange={(status) => filter({ status })}
              />
            </FormField>
            <FormField label="Kind">
              <Select
                options={kindOptions}
                value={filters.kind}
                onValueChange={(kind) => filter({ kind })}
              />
            </FormField>
          </div>
          {data.items.length === 0 ? (
            <EmptyState title="No source matches" description="Change the search or the filters." />
          ) : (
            <ul className="divide-y divide-line rounded-card border border-line bg-surface">
              {data.items.map((source) => (
                <SourceRow key={source.id} source={source} mayManage={mayManage} />
              ))}
            </ul>
          )}
          <Pager
            label="Pages of sources"
            page={page}
            pageSize={PAGE_SIZE}
            total={data.total}
            onChange={setPage}
          />
        </>
      )}
    </section>
  );
}
