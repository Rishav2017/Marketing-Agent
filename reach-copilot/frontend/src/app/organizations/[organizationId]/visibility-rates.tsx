import type { ReactNode } from "react";
import { LABELS } from "@/components/results/wording";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { engineLook, percent, plural, useEngines, type EngineNumbers } from "./visibility/data";
import { longDate } from "./visibility/weeks";

/** As many as the chart below shows, so both share one request. */
export const CHECKS_SHOWN = 12;

/** The newest rate of each engine. They are never added up, because engines differ. */
export function VisibilityRates() {
  const { data: engines, error } = useEngines(CHECKS_SHOWN);
  if (!engines) {
    return error ? (
      <NoData>The rates could not be loaded. You can try again at the chart below.</NoData>
    ) : (
      <Skeleton className="h-16 w-full" />
    );
  }
  if (engines.length === 0) return <NoData>No AI assistant was asked about your brand yet.</NoData>;
  return (
    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {engines.map((engine) => (
        <EngineRate key={engine.engine} engine={engine} />
      ))}
    </dl>
  );
}

function EngineRate({ engine }: { engine: EngineNumbers }) {
  const { name, neverSearches } = engineLook(engine.engine);
  const newestFirst = [...engine.weeks].sort((one, other) => (one.week < other.week ? 1 : -1));
  // A check without answers has no rate. The date then tells how old the last one is.
  const known = newestFirst.find(({ mention_rate: rate }) => rate !== null);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-muted">{name}</dt>
      {known ? (
        <>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="text-title font-semibold tabular-nums">{percent(known.mention_rate!)}</span>
            <Badge tone={LABELS.measured.tone}>{LABELS.measured.name}</Badge>
          </dd>
          <dd className="text-small text-muted">
            In {known.brand_mentions} of {plural(known.answered, "answer")}, week of{" "}
            {longDate(known.week)}.{neverSearches && " Answered from memory, without a web search."}
          </dd>
        </>
      ) : (
        <dd>
          <NoData>
            {newestFirst.length === 0
              ? `${name} was not asked yet.`
              : newestFirst[0].pending > 0
                ? `${name} has not answered yet. The check is still running.`
                : `${name} gave no answers in the last ${plural(newestFirst.length, "check")}.`}
          </NoData>
        </dd>
      )}
    </div>
  );
}

function NoData({ children }: { children: ReactNode }) {
  return (
    <p className="text-small text-muted">
      <span className="font-semibold text-ink">No data.</span> {children}
    </p>
  );
}
