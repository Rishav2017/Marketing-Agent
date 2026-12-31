import type { Tx } from "../db/client";
import { METRICS, type ArtifactType, type Metric } from "./metrics";

export type OutcomeRow = { id: string; metric: Metric; dimension: string; day: string; source: string; value: number; currency: string | null };

type Common = { metric: Metric; dimension: string; unit: string; currency: string | null; from: string; to: string; days: number; /** The rows this was worked out from: the evidence. */ rowIds: string[] };
/** Counts that add up: a total is meaningful. */
export type AdditiveSummary = Common & { kind: "additive"; total: number };
/**
 * Readings at a moment: no total and no average. `change` is latest minus first;
 * `improved` says whether that is the good direction for this metric (a lower rank is better).
 */
export type PointSummary = Common & { kind: "point"; first: number; latest: number; best: number; change: number; improved: boolean | null };
export type MetricSummary = AdditiveSummary | PointSummary;

export type Window = { from: string; to: string };

const SELECT = `select id, metric, dimension, to_char(day, 'YYYY-MM-DD') as day, source, value::float8 as value, currency`;

/**
 * Summarises rows of ONE artifact. Rows are grouped by metric, dimension and currency, so a rank
 * for one keyword is never mixed with another's, and money in two currencies is never added.
 */
export function summarize(rows: OutcomeRow[]): MetricSummary[] {
  const groups = new Map<string, OutcomeRow[]>();
  for (const r of rows) {
    const key = `${r.metric}\u0000${r.dimension}\u0000${r.currency ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: MetricSummary[] = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => a.day.localeCompare(b.day));
    const { metric, dimension, currency } = sorted[0];
    const m = METRICS[metric];
    const common: Common = { metric, dimension, unit: m.unit, currency, from: sorted[0].day, to: sorted.at(-1)!.day, days: new Set(sorted.map((r) => r.day)).size, rowIds: sorted.map((r) => r.id) };
    if (m.kind === "additive") {
      out.push({ ...common, kind: "additive", total: sorted.reduce((sum, r) => sum + r.value, 0) });
    } else {
      const first = sorted[0].value;
      const latest = sorted.at(-1)!.value;
      const values = sorted.map((r) => r.value);
      const change = latest - first;
      out.push({
        ...common,
        kind: "point",
        first,
        latest,
        best: m.better === "lower" ? Math.min(...values) : Math.max(...values),
        change,
        improved: change === 0 ? null : m.better === "lower" ? change < 0 : change > 0,
      });
    }
  }
  return out.sort((a, b) => a.metric.localeCompare(b.metric) || a.dimension.localeCompare(b.dimension) || (a.currency ?? "").localeCompare(b.currency ?? ""));
}

/** Everything measured for one artifact in a window, with its summary. For the brain: read-only. */
export async function outcomesFor(tx: Tx, artifactType: ArtifactType, artifactId: string, window: Window): Promise<{ rows: OutcomeRow[]; summary: MetricSummary[] }> {
  const rows = await tx.query<OutcomeRow>(
    `${SELECT} from outcomes where artifact_type = $1 and artifact_id = $2 and day between $3::date and $4::date order by day, metric, dimension`,
    [artifactType, artifactId, window.from, window.to],
  );
  return { rows, summary: summarize(rows) };
}

export type ArtifactOutcomes = { artifactType: ArtifactType; artifactId: string; summary: MetricSummary[] };
export type Unattributed = { key: string; attribution: "no_match" | "ambiguous"; candidates: string[]; summary: MetricSummary[] };

/**
 * The organisation's outcomes in a window: one entry per artifact, and separately what could
 * not be given to one artifact. Nothing is summed across artifacts here: a caller that wants
 * an organisation-wide figure adds the additive totals itself and leaves the point readings alone.
 */
export async function outcomeSummary(tx: Tx, window: Window): Promise<{ artifacts: ArtifactOutcomes[]; unattributed: Unattributed[] }> {
  const rows = await tx.query<OutcomeRow & { artifact_type: string; artifact_id: string; attribution: string; detail: { candidates?: unknown } }>(
    `${SELECT}, artifact_type, artifact_id, attribution, detail from outcomes where day between $1::date and $2::date order by artifact_type, artifact_id, day`,
    [window.from, window.to],
  );
  const by = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${r.artifact_type}\u0000${r.artifact_id}`;
    by.set(key, [...(by.get(key) ?? []), r]);
  }
  const artifacts: ArtifactOutcomes[] = [];
  const unattributed: Unattributed[] = [];
  for (const group of by.values()) {
    const { artifact_type, artifact_id } = group[0];
    if (artifact_type === "unattributed") {
      const ambiguous = group.find((r) => r.attribution === "ambiguous");
      const candidates = Array.isArray(ambiguous?.detail.candidates) ? ambiguous.detail.candidates.filter((c): c is string => typeof c === "string") : [];
      unattributed.push({ key: artifact_id, attribution: ambiguous ? "ambiguous" : "no_match", candidates, summary: summarize(group) });
    } else {
      artifacts.push({ artifactType: artifact_type as ArtifactType, artifactId: artifact_id, summary: summarize(group) });
    }
  }
  return { artifacts, unattributed };
}
