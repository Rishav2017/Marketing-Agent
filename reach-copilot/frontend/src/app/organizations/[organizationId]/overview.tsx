"use client";

import clsx from "clsx";
import { MessagesSquare } from "lucide-react";
import Link from "next/link";
import type { ComponentProps } from "react";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useOrganization } from "@/lib/organization";
import { useAddressQuery } from "@/lib/use-address-query";
import { definitionsByName, useSummary } from "./analytics/analytics-api";
import { OverTimeCard } from "./analytics/over-time";
import { readPeriod, type Period } from "./analytics/period";
import { PeriodPicker } from "./analytics/period-picker";
import { AttentionList } from "./attention-list";
import { BestOpportunities } from "./best-opportunities";
import { KeyFigures } from "./key-figures";
import { useOverview, type OverviewQuery } from "./overview-api";
import { RecentActivity } from "./recent-activity";
import { SetupProgress } from "./setup-progress";
import { VisibilityChart } from "./visibility-chart";

/** Each part loads and fails by itself, so one problem never takes the page down. */
export function Overview() {
  const { name, can } = useOrganization();
  const overview = useOverview();
  const { data } = overview;
  const { query: address, change } = useAddressQuery();
  const { preset, period } = readPeriod(address);
  // Without a single thread there is nothing to count, so there are no figures to show.
  const isNew = data?.has_threads === false;
  const showsThreads = can("view_work") && !isNew;
  return (
    <>
      <PageHeader title="Overview" description={name} />
      <div className="flex flex-col gap-6">
        <RightNow query={overview} />
        {isNew ? (
          <NothingFound query={overview} />
        ) : (
          can("view_analytics") && (
            <Numbers
              preset={preset}
              period={period}
              onPeriodChange={change}
              pendingApprovals={data?.pending_approvals ?? null}
            />
          )
        )}
        {data && (
          <div className={clsx("grid items-start gap-6", showsThreads && "lg:grid-cols-2")}>
            {showsThreads && (
              <BestOpportunities opportunities={data.opportunities} query={overview} />
            )}
            <RecentActivity overview={data} query={overview} />
          </div>
        )}
        {data && can("view_analytics") && (
          <>
            {!isNew && <TrendChart period={period} />}
            <VisibilityChart />
          </>
        )}
      </div>
    </>
  );
}

function RightNow({ query }: { query: OverviewQuery }) {
  const { data, error } = query;
  if (!data) {
    return (
      <Card>
        {error ? (
          <LoadProblem title="The overview could not be loaded" titleAs="h2" query={query} />
        ) : (
          <Loading label="Loading what needs your attention">
            <div className="flex flex-col gap-3">
              <Skeleton className="h-6 w-48" />
              <Skeleton className="h-5 w-4/5" />
              <Skeleton className="h-5 w-3/5" />
            </div>
          </Loading>
        )}
      </Card>
    );
  }
  const { setup, attention, failed } = data;
  const hasOpenSteps = setup?.steps.some(({ done, optional }) => !done && !optional) ?? false;
  const incomplete = failed.includes("attention");
  return (
    <>
      {setup && <SetupProgress setup={setup} />}
      {failed.includes("setup") && (
        <Card>
          <LoadProblem title="Your setup could not be checked" titleAs="h2" query={query} />
        </Card>
      )}
      {(attention.length > 0 || incomplete || !hasOpenSteps) && (
        <AttentionList groups={attention} incomplete={incomplete} query={query} />
      )}
    </>
  );
}

function NothingFound({ query: { data } }: { query: OverviewQuery }) {
  const { can, pagePath } = useOrganization();
  const canSearch =
    can("manage_discovery") &&
    data?.setup?.steps.some(({ step, done }) => step === "searches" && done);
  return (
    <Card>
      <EmptyState
        icon={<MessagesSquare aria-hidden />}
        titleAs="h2"
        title="No threads have been found yet"
        description={
          canSearch
            ? "Your searches run by themselves. You can also start the first one now. Threads and figures then appear here."
            : "Once the setup is finished, searches run by themselves. Threads and figures then appear here."
        }
        action={
          canSearch && (
            <Link href={pagePath("/ranking")} className={buttonClass()}>
              Start a scan
            </Link>
          )
        }
      />
    </Card>
  );
}

interface NumbersProps extends Pick<ComponentProps<typeof PeriodPicker>, "preset" | "period"> {
  onPeriodChange: ComponentProps<typeof PeriodPicker>["onChange"];
  pendingApprovals: number | null;
}

function Numbers({ preset, period, onPeriodChange, pendingApprovals }: NumbersProps) {
  const { pagePath } = useOrganization();
  const summary = useSummary(period);
  const days = new URLSearchParams(
    preset ? { days: preset } : { from: period.firstDay, to: period.lastDay },
  );
  return (
    <section aria-labelledby="figures-title" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="figures-title" className="text-heading font-semibold">
          Key figures
        </h2>
        <Link href={pagePath(`/analytics?${days}`)} className={linkClass}>
          See all analytics
        </Link>
      </div>
      <PeriodPicker preset={preset} period={period} onChange={onPeriodChange} />
      <KeyFigures summary={summary} period={period} pendingApprovals={pendingApprovals} />
    </section>
  );
}

/** Of the same period as the key figures. Its own request, so it never holds them up. */
function TrendChart({ period }: { period: Period }) {
  const { data } = useSummary(period);
  if (!data) return null;
  return <OverTimeCard definitions={definitionsByName(data.definitions)} period={period} />;
}
