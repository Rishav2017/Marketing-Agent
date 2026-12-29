"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";

/** For someone who opens the address of a section their role does not include. */
export function NotAllowed({ who }: { who: string }) {
  return (
    <Card>
      <EmptyState
        titleAs="h2"
        title="Your role does not include this"
        description={`${who} Ask an owner or admin if you need it.`}
      />
    </Card>
  );
}

export function LoadError({
  title,
  query,
}: {
  title: string;
  query: { error: Error | null; isFetching: boolean; refetch: () => unknown };
}) {
  const { error } = query;
  const known = error instanceof ApiError;
  return (
    <ErrorState
      title={title}
      description={known ? describeError(error) : "Something went wrong. Please try again."}
      requestId={known ? error.requestId : null}
      onRetry={() => void query.refetch()}
      retrying={query.isFetching}
    />
  );
}

export function LoadingRows({ label }: { label: string }) {
  return (
    <Loading label={label}>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    </Loading>
  );
}

export function Pager({
  label,
  page,
  pageSize,
  total,
  onPageChange,
}: {
  /** Names the buttons' group for screen readers. */
  label: string;
  /** Counted from 1. */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1 && page === 1) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3">
      <p aria-live="polite" className="text-muted">
        Page {page} of {pages}, {total} in all
      </p>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.min(page - 1, pages))}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={page >= pages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
