"use client";

import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import { useState } from "react";
import { BarTable } from "@/components/charts/bar-table";
import { SeriesKey } from "@/components/charts/series";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import {
  engineLook,
  percent,
  plural,
  type AnswerFilter,
  type EngineNumbers,
  type WeekNumbers,
} from "./data";
import { longDate } from "./weeks";

const BARS_SHOWN = 6;

interface EngineCardProps {
  engine: EngineNumbers;
  week: string;
  onShowAnswers: (engine: string, filter: AnswerFilter) => void;
}

/** One engine in one week. Engines are never added up. */
export function EngineCard({ engine, week, onShowAnswers }: EngineCardProps) {
  const { name, slot, neverSearches } = engineLook(engine.engine);
  const numbers = engine.weeks.find((item) => item.week === week);
  const show = (filter: AnswerFilter) => onShowAnswers(engine.engine, filter);

  return (
    <Card
      titleAs="h3"
      title={
        <span className="flex items-center gap-2">
          <SeriesKey slot={slot} />
          {name}
        </span>
      }
      description={neverSearches && "Answered from memory, without searching the web."}
    >
      {numbers ? (
        <Numbers name={name} numbers={numbers} show={show} />
      ) : (
        <p className="text-muted">{name} was not asked in this week.</p>
      )}
    </Card>
  );
}

function Numbers({
  name,
  numbers,
  show,
}: {
  name: string;
  numbers: WeekNumbers;
  show: (filter: AnswerFilter) => void;
}) {
  const { mention_rate: rate, answered, failed, pending, share, brand_mentions: mentions } = numbers;
  const absent = answered - mentions;
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-muted">Mention rate</p>
        <p className="text-title font-semibold">{rate === null ? "No data" : percent(rate)}</p>
        <p className="text-small text-muted">
          {rate === null
            ? "There are no answers in this week, so there is nothing to measure."
            : `Your brand is in ${mentions} of ${plural(answered, "answer")}.`}
        </p>
        {rate !== null && <Change change={numbers.change} />}
        {(failed > 0 || pending > 0) && (
          <p className="mt-1 flex flex-wrap gap-2">
            {failed > 0 && <Badge tone="danger">{failed} failed</Badge>}
            {pending > 0 && <Badge>{pending} waiting</Badge>}
            <span className="text-small text-muted">Not counted in the rate.</span>
          </p>
        )}
      </div>

      {rate !== null && (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <h4 className="font-medium">Against competitors</h4>
          <p className="text-small text-muted">
            {share
              ? `Your share of all mentions is ${percent(share.share)} (${share.brand_mentions} of ${share.all_mentions}).`
              : "Neither you nor a competitor was mentioned, so there is no share."}
          </p>
          <Bars name={name} numbers={numbers} rate={rate} />
          {numbers.competitors.length === 0 && (
            <p className="text-small text-muted">
              No competitors were tracked, so the share says nothing yet.
            </p>
          )}
        </div>
      )}
      <div className="mt-auto flex flex-wrap gap-x-4 gap-y-2 text-small">
        {absent > 0 && (
          <button type="button" className={linkClass} onClick={() => show("absent")}>
            {plural(absent, "question")} without you
            <span className="sr-only"> on {name}</span>
          </button>
        )}
        {answered > 0 && (
          <button type="button" className={linkClass} onClick={() => show("answered")}>
            Read {plural(answered, "answer")}
            <span className="sr-only"> from {name}</span>
          </button>
        )}
        {failed > 0 && (
          <button type="button" className={linkClass} onClick={() => show("failed")}>
            See what failed<span className="sr-only"> on {name}</span>
          </button>
        )}
      </div>
    </>
  );
}

function Change({ change }: { change: WeekNumbers["change"] }) {
  if (!change) return <p className="text-small text-muted">No earlier week to compare with.</p>;
  const points = Math.round(change.difference * 100);
  const Icon = points > 0 ? ArrowUp : points < 0 ? ArrowDown : ArrowRight;
  const words =
    points === 0
      ? "No change"
      : `${points > 0 ? "Up" : "Down"} ${plural(Math.abs(points), "point")}`;
  return (
    <p className="flex gap-1 text-small">
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {words}
        <span className="text-muted">
          {` since the week of ${longDate(change.since_week)}, on the ${plural(change.questions, "question")} answered both times`}
        </span>
      </span>
    </p>
  );
}

function Bars({ name, numbers, rate }: { name: string; numbers: WeekNumbers; rate: number }) {
  const [showAll, setShowAll] = useState(false);
  const { competitors } = numbers;
  const shown = showAll ? competitors : competitors.slice(0, BARS_SHOWN);
  return (
    <>
      <BarTable
        label={`Mention rate on ${name}, you and your competitors`}
        nameHeader="Name"
        valueHeader="Mention rate"
        max={1}
        format={percent}
        bars={[
          {
            key: "brand",
            name: "Your brand",
            value: rate,
            note: `${numbers.brand_mentions} of ${plural(numbers.answered, "answer")}`,
            highlight: true,
          },
          ...shown.map((competitor) => ({
            key: `competitor ${competitor.name}`,
            name: competitor.name,
            value: competitor.mention_rate,
            note: `${competitor.mentions} of ${plural(competitor.answers, "answer")}`,
          })),
        ]}
      />
      {competitors.length > BARS_SHOWN && (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "Show fewer" : `Show all ${competitors.length} competitors`}
        </Button>
      )}
    </>
  );
}
