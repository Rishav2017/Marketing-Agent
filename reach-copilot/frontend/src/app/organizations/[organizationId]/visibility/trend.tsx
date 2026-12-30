"use client";

import { useState } from "react";
import { LineChart } from "@/components/charts/line-chart";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { engineLook, percent, plural, type EngineNumbers } from "./data";
import { allWeeksBetween, shortWeekLabel, weekLabel } from "./weeks";

const measures = [
  { value: "rate", label: "Mention rate" },
  { value: "share", label: "Share of mentions" },
] as const;

export function Trend({
  engines,
  title = "Trend",
}: {
  engines: readonly EngineNumbers[];
  title?: string;
}) {
  const [measure, setMeasure] = useState<(typeof measures)[number]["value"]>("rate");
  const weeks = allWeeksBetween(engines.flatMap((engine) => engine.weeks.map(({ week }) => week)));

  return (
    <Card
      title={title}
      description={
        measure === "rate"
          ? "The part of each engine's answers that mention your brand. Gaps are weeks without answers."
          : "Your part of all mentions of you and your competitors. Gaps are weeks where nobody was mentioned."
      }
      actions={
        <div className="w-48">
          <Select
            aria-label="Measure"
            options={measures}
            value={measure}
            onValueChange={setMeasure}
          />
        </div>
      }
    >
      <LineChart
        label={measure === "rate" ? "Mention rate per engine" : "Share of mentions per engine"}
        pointName="Week"
        format={percent}
        ticks={[0, 0.25, 0.5, 0.75, 1]}
        points={weeks.map((week) => ({
          key: week,
          label: weekLabel(week),
          shortLabel: shortWeekLabel(week),
        }))}
        series={engines.map((engine) => {
          const byWeek = new Map(engine.weeks.map((numbers) => [numbers.week, numbers]));
          const inOrder = weeks.map((week) => byWeek.get(week));
          return {
            key: engine.engine,
            name: engineLook(engine.engine).name,
            slot: engineLook(engine.engine).slot,
            values: inOrder.map((numbers) =>
              measure === "rate" ? (numbers?.mention_rate ?? null) : (numbers?.share?.share ?? null),
            ),
            notes: inOrder.map((numbers) => {
              if (measure === "share") {
                const share = numbers?.share;
                return share
                  ? `${share.brand_mentions} of ${plural(share.all_mentions, "mention")}`
                  : null;
              }
              return numbers?.answered
                ? `${numbers.brand_mentions} of ${plural(numbers.answered, "answer")}`
                : null;
            }),
          };
        })}
      />
    </Card>
  );
}
