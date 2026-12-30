import type { Evidence, Label, Metric, Result } from "./results-api";

export const METRICS: Record<Metric, string> = { visits: "Visits", leads: "Leads" };

export const LABELS: Record<Label, { name: string; tone: "success" | "accent" | "warning" }> = {
  measured: { name: "Measured", tone: "success" },
  attributed: { name: "Attributed", tone: "accent" },
  estimated: { name: "Estimated", tone: "warning" },
};

export const EVIDENCE: Record<Evidence, string> = {
  tagged_link: "Your analytics counted the tagged link",
  referrer: "Your analytics shows visits from Reddit that fit this reply",
  told_us: "The person said this reply brought them",
  own_records: "Counted in your own records",
  estimate: "Your own estimate",
};

export const SOURCES: Record<Result["source"], string> = {
  by_hand: "By hand",
  import: "Import",
  tagged_link: "Import, by link tag",
};

/** The same choices as `allowed_evidence` in src/reach_copilot/results/models.py. */
export function evidenceFor(metric: Metric, credited: boolean): Evidence[] {
  if (metric === "visits") return ["tagged_link", "referrer", "estimate"];
  return credited ? ["tagged_link", "told_us"] : ["own_records", "estimate"];
}

const day = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** A day without a time, which must not move with the reader's time zone. */
export const formatDay = (isoDay: string) => day.format(new Date(`${isoDay}T00:00:00Z`));

export const formatAmount = (amount: number) => amount.toLocaleString("en");
