"use client";

import { ErrorState } from "@/components/ui/error-state";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";

/** Shown in place of something that could not be loaded. */
export function LoadProblem({
  title,
  titleAs,
  query,
}: {
  title: string;
  titleAs?: "h1" | "h2";
  query: { error: Error | null; isFetching: boolean; refetch: () => unknown };
}) {
  const known = query.error instanceof ApiError ? query.error : null;
  return (
    <ErrorState
      title={title}
      titleAs={titleAs}
      description={known ? describeError(known) : "Something went wrong. Please try again."}
      requestId={known?.requestId}
      retrying={query.isFetching}
      onRetry={() => void query.refetch()}
    />
  );
}
