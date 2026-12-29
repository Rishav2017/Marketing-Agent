"use client";

import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import type { useSession } from "@/lib/auth/session";

/** Shown until we know who is signed in, or when we could not find out. */
export function SessionPending({ session }: { session: ReturnType<typeof useSession> }) {
  const { error } = session;
  if (error) {
    const known = error instanceof ApiError ? error : null;
    return (
      <ErrorState
        titleAs="h1"
        title="Your account could not be loaded"
        description={known ? describeError(known) : "Something went wrong. Please try again."}
        requestId={known?.requestId}
        retrying={session.isFetching}
        onRetry={() => void session.refetch()}
      />
    );
  }
  return (
    <Loading label="Loading your account">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-3/5" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    </Loading>
  );
}
