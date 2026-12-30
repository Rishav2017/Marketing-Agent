import { Loading, Skeleton } from "@/components/ui/skeleton";
import { AuthCard } from "./auth-card";

/** Shown for the moment before the page knows whether an email link opened it. */
export function LinkPending({ title }: { title: string }) {
  return (
    <AuthCard title={title}>
      <Loading label="Loading">
        <div className="flex flex-col gap-4">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-control w-full" />
          <Skeleton className="h-control-lg w-full" />
        </div>
      </Loading>
    </AuthCard>
  );
}
