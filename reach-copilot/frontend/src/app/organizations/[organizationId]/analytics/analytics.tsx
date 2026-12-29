"use client";

import clsx from "clsx";
import { ChartColumn, Download } from "lucide-react";
import Link from "next/link";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { formatDay } from "@/components/results/wording";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useOrganization } from "@/lib/organization";
import { useAddressQuery } from "@/lib/use-address-query";
import { definitionsByName, useExportAddress, useSummary } from "./analytics-api";
import { Breakdown } from "./breakdown";
import { Figures } from "./figures";
import { OverTimeCard } from "./over-time";
import { readPeriod } from "./period";
import { PeriodPicker } from "./period-picker";

export function Analytics() {
  const { can } = useOrganization();
  if (!can("view_analytics")) {
    return (
      <>
        <PageHeader title="Analytics" />
        <Card>
          <EmptyState
            titleAs="h2"
            title="You cannot see analytics"
            description="Ask an owner or an admin for a role that may."
          />
        </Card>
      </>
    );
  }
  return <Report />;
}

function Report() {
  const { can, pagePath } = useOrganization();
  const { query: address, change } = useAddressQuery();
  const { preset, period } = readPeriod(address);
  const summary = useSummary(period);
  const exportAddress = useExportAddress(period);
  const { data } = summary;
  const definitions = data && definitionsByName(data.definitions);
  const hasNothing = data?.figures.every(({ value }) => value === null);

  return (
    <>
      <PageHeader
        title="Analytics"
        description="What your searches found, what became of it, and what it brought you."
        actions={
          can("export_analytics") && (
            <a href={exportAddress} download className={buttonClass({ variant: "secondary" })}>
              <Download aria-hidden className="size-4" />
              Download CSV
            </a>
          )
        }
      />
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <PeriodPicker
            preset={preset}
            period={period}
            onChange={(changes) => change(changes, { addsToHistory: true })}
          />
          <p aria-live="polite" className="text-small text-muted">
            {formatDay(period.firstDay)} to {formatDay(period.lastDay)}. Days are in UTC.
          </p>
        </div>
        {!data && summary.error ? (
          <LoadProblem title="The figures could not be loaded" titleAs="h2" query={summary} />
        ) : !data || !definitions ? (
          <Loading label="Loading the figures">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }, (_, card) => (
                <Skeleton key={card} className="h-36 w-full" />
              ))}
            </div>
          </Loading>
        ) : (
          <div
            aria-busy={summary.isPlaceholderData || undefined}
            className={clsx(
              "flex flex-col gap-6 transition-opacity",
              summary.isPlaceholderData && "opacity-50",
            )}
          >
            {hasNothing ? (
              <Card>
                <EmptyState
                  icon={<ChartColumn />}
                  titleAs="h2"
                  title="Nothing happened in this period"
                  description="Figures appear once threads are found, replies are approved and published, or visits and leads are entered. Until then we show no numbers instead of zeros."
                  action={
                    can("view_work") && (
                      <Link href={pagePath("/opportunities")} className={buttonClass()}>
                        See opportunities
                      </Link>
                    )
                  }
                />
              </Card>
            ) : (
              <>
                <Figures definitions={definitions} figures={data.figures} />
                <OverTimeCard definitions={definitions} period={period} />
                <Breakdown definitions={definitions} period={period} />
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
