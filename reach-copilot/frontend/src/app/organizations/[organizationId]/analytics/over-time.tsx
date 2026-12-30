"use client";

import { useState } from "react";
import { LineChart } from "@/components/charts/line-chart";
import type { SeriesSlot } from "@/components/charts/series";
import { LoadProblem } from "@/components/load-problem";
import { formatDay, LABELS } from "@/components/results/wording";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import {
  countsOf,
  figureOf,
  formatValue,
  useOverTime,
  type Definitions,
  type Figure,
  type FigureName,
  type OverTime,
} from "./analytics-api";
import type { Period } from "./period";

/** Numbers with different labels are separate lines, never one sum. */
const LINES = {
  discovery_volume: ["discovery_volume"],
  high_intent_opportunities: ["high_intent_opportunities"],
  opportunity_conversion: ["opportunity_conversion"],
  approval_rate: ["approval_rate"],
  publishing_rate: ["publishing_rate"],
  replies_published: ["replies_published"],
  replies_live: ["replies_live"],
  replies_removed: ["replies_removed"],
  reply_survival: ["reply_survival"],
  upvotes: ["upvotes"],
  visits: ["visits_measured", "visits_attributed", "visits_estimated"],
  leads: ["leads_measured", "leads_attributed"],
  conversion_rate: ["conversion_rate"],
} satisfies Record<string, FigureName[]>;
type Choice = keyof typeof LINES;
const LABEL_SLOTS: Record<keyof typeof LABELS, SeriesSlot> = {
  measured: 1,
  attributed: 2,
  estimated: 3,
};
const UNITS: Record<OverTime["unit"], string> = { day: "Day", week: "Week", month: "Month" };

const shortDay = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });

function noteOf(figure: Figure) {
  const parts = [
    countsOf(figure),
    figure.never_checked ? `${figure.never_checked} never checked` : null,
    figure.name === "upvotes" ? figure.note : null,
  ].filter(Boolean);
  return parts.join(", ") || null;
}

export function OverTimeCard({ definitions, period }: { definitions: Definitions; period: Period }) {
  const [choice, setChoice] = useState<Choice>("discovery_volume");
  const query = useOverTime(period);
  const { data } = query;
  const names: FigureName[] = LINES[choice];
  const { kind, date } = definitions[names[0]];
  const titleOf = (value: Choice) =>
    value === "visits" ? "Visits" : value === "leads" ? "Leads" : definitions[value].title;
  const options = (Object.keys(LINES) as Choice[]).map((value) => ({ value, label: titleOf(value) }));
  const isEmpty = data?.parts.every(({ figures }) =>
    names.every((name) => figureOf(figures, name).value === null),
  );

  return (
    <Card
      title="Change over time"
      description={`${date} Gaps are times without data.`}
      actions={
        <div className="w-56">
          <Select aria-label="Figure" options={options} value={choice} onValueChange={setChoice} />
        </div>
      }
    >
      {!data && query.error ? (
        <LoadProblem title="The chart could not be loaded" query={query} />
      ) : !data ? (
        <Loading label="Loading the chart">
          <Skeleton className="h-64 w-full" />
        </Loading>
      ) : isEmpty ? (
        <EmptyState
          title="No data"
          titleAs="h3"
          description={figureOf(data.parts.at(-1)!.figures, names[0]).reason}
        />
      ) : (
        <LineChart
          label={titleOf(choice)}
          pointName={UNITS[data.unit]}
          format={(value) => formatValue(value, kind)}
          ticks={kind === "rate" ? [0, 0.25, 0.5, 0.75, 1] : undefined}
          points={data.parts.map(({ period: { first_day, last_day } }) => ({
            key: first_day,
            label:
              first_day === last_day
                ? formatDay(first_day)
                : `${formatDay(first_day)} to ${formatDay(last_day)}`,
            shortLabel: shortDay.format(new Date(`${first_day}T00:00:00Z`)),
          }))}
          series={names.map((name) => {
            const { label, title } = definitions[name];
            const figures = data.parts.map((part) => figureOf(part.figures, name));
            return {
              key: name,
              name: names.length > 1 ? LABELS[label].name : `${title} (${label})`,
              slot: names.length > 1 ? LABEL_SLOTS[label] : 1,
              values: figures.map(({ value }) => value),
              notes: figures.map(noteOf),
            };
          })}
        />
      )}
    </Card>
  );
}
