import type { Tx } from "../db/client";
import type { Attribution } from "./attribute";
import { METRICS, type ArtifactType, type Metric, type Source } from "./metrics";

export type OutcomeInput = {
  /** The artifact, or what was measured when no single artifact could be named. */
  target: { artifactType: ArtifactType; artifactId: string } | { unattributed: string; attribution: "no_match" | "ambiguous" };
  metric: Metric;
  dimension?: string;
  /** YYYY-MM-DD. */
  day: string;
  source: Source;
  value: number;
  currency?: string;
  detail?: Record<string, unknown>;
};

/** Where a measurement of an address goes: to its article, or to "unattributed" under the address or key given. */
export function targetOf(a: Attribution, unattributedKey: string): { target: OutcomeInput["target"]; detail: Record<string, unknown> } {
  if (a.attribution === "matched") return { target: { artifactType: a.artifactType, artifactId: a.artifactId }, detail: {} };
  return {
    target: { unattributed: unattributedKey.slice(0, 600), attribution: a.attribution },
    detail: a.attribution === "ambiguous" ? { candidates: a.candidates } : {},
  };
}

/**
 * Writes measurements. The same measurement (artifact, metric, dimension, day, source) written
 * again replaces the earlier value, so any sync can be run any number of times.
 */
export async function recordOutcomes(tx: Tx, orgId: string, rows: OutcomeInput[]): Promise<number> {
  let written = 0;
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.day) || !Number.isFinite(r.value)) continue;
    // Money always carries its currency; nothing else does.
    if ((METRICS[r.metric].unit === "minor") !== Boolean(r.currency)) continue;
    await tx.query(
      `insert into outcomes (org_id, artifact_type, artifact_id, metric, dimension, day, source, value, currency, attribution, detail)
       values ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11::text::jsonb)
       on conflict (org_id, artifact_type, artifact_id, metric, dimension, day, source)
       do update set value = excluded.value, currency = excluded.currency, attribution = excluded.attribution, detail = excluded.detail, recorded_at = now()`,
      [
        orgId,
        "artifactType" in r.target ? r.target.artifactType : "unattributed",
        "artifactType" in r.target ? r.target.artifactId : r.target.unattributed,
        r.metric,
        (r.dimension ?? "").slice(0, 300),
        r.day,
        r.source,
        r.value,
        r.currency ?? null,
        "artifactType" in r.target ? "matched" : r.target.attribution,
        JSON.stringify(r.detail ?? {}),
      ],
    );
    written++;
  }
  return written;
}
