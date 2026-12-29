import clsx from "clsx";
import { LoadProblem } from "@/components/load-problem";
import { formatDay, LABELS } from "@/components/results/wording";
import { Badge } from "@/components/ui/badge";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import {
  definitionsByName,
  figureOf,
  formatValue,
  type FigureName,
  type useSummary,
} from "./analytics/analytics-api";
import type { Period } from "./analytics/period";
import { VisibilityRates } from "./visibility-rates";

/** Numbers with different labels stand under one title, but are never added up. */
const TILES: { title: string; names: FigureName[] }[] = [
  { title: "Threads found", names: ["discovery_volume"] },
  { title: "High-intent opportunities", names: ["high_intent_opportunities"] },
  { title: "Replies published", names: ["replies_published"] },
  { title: "Replies live", names: ["replies_live"] },
  { title: "Replies removed", names: ["replies_removed"] },
  { title: "Upvotes", names: ["upvotes"] },
  { title: "Visits", names: ["visits_measured", "visits_attributed", "visits_estimated"] },
  { title: "Leads", names: ["leads_measured", "leads_attributed"] },
];

export function KeyFigures({
  summary,
  period,
  pendingApprovals,
}: {
  summary: ReturnType<typeof useSummary>;
  period: Period;
  /** Null when it is not known. */
  pendingApprovals: number | null;
}) {
  const { data } = summary;
  if (!data) {
    return summary.error ? (
      <LoadProblem title="The figures could not be loaded" query={summary} />
    ) : (
      <Loading label="Loading the figures">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 9 }, (_, tile) => (
            <Skeleton key={tile} className="h-24 w-full" />
          ))}
        </div>
      </Loading>
    );
  }
  const definitions = definitionsByName(data.definitions);
  return (
    <div className="flex flex-col gap-2">
      <p aria-live="polite" className="text-small text-muted">
        {formatDay(period.firstDay)} to {formatDay(period.lastDay)}. Days are in UTC.
      </p>
      <ul
        aria-busy={summary.isPlaceholderData || undefined}
        className={clsx(
          "grid gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3",
          summary.isPlaceholderData && "opacity-50",
        )}
      >
        {pendingApprovals !== null && (
          <li className={tileClass}>
            <h3 className="font-medium">Pending approvals</h3>
            <p className="flex flex-wrap items-center gap-2">
              <span className={valueClass}>{pendingApprovals.toLocaleString("en")}</span>
              <Badge tone={LABELS.measured.tone}>{LABELS.measured.name}</Badge>
            </p>
            <p className="text-small text-muted">Right now, whatever the period.</p>
          </li>
        )}
        {TILES.map(({ title, names }) => {
          const figures = names.map((name) => figureOf(data.figures, name));
          const known = figures.filter(({ value }) => value !== null);
          return (
            <li key={title} className={tileClass}>
              <h3 className="font-medium">{title}</h3>
              {known.map(({ name, value, note }) => {
                const { label, kind } = definitions[name];
                return (
                  <div key={name}>
                    <p className="flex flex-wrap items-center gap-2">
                      <span className={valueClass}>{formatValue(value!, kind)}</span>
                      <Badge tone={LABELS[label].tone}>{LABELS[label].name}</Badge>
                    </p>
                    {note && <p className="text-small text-muted">{note}</p>}
                  </div>
                );
              })}
              {known.length === 0 && (
                <p className="text-small text-muted">
                  <span className="font-semibold text-ink">No data.</span>{" "}
                  {names.length > 1
                    ? `No ${title.toLowerCase()} are recorded for this period.`
                    : figures[0].reason}
                </p>
              )}
            </li>
          );
        })}
        <li className={clsx(tileClass, "sm:col-span-full")}>
          <h3 className="font-medium">AI visibility rate</h3>
          <p className="text-small text-muted">
            How many of each assistant&apos;s answers mention your brand, in the newest weekly
            check that has any, whatever the period.
          </p>
          <VisibilityRates />
        </li>
      </ul>
    </div>
  );
}

const tileClass = "flex min-w-0 flex-col gap-1 rounded-card border border-line bg-surface p-4";
const valueClass = "text-title font-semibold tabular-nums";
