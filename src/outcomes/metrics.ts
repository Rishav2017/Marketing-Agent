/**
 * Every metric an outcome can be, with its unit and how it may be summarised.
 *
 * - "additive": counts that add up over days (clicks, spend). A summary may total them.
 * - "point": a reading at a moment (a rank). Adding or averaging days is meaningless, so a
 *   summary gives the first, the latest and the best reading, and never a total.
 *
 * Units, stated once:
 * - count: a whole number of things.
 * - position: a place in search results, 1 is the top; lower is better. `rank` is a whole
 *   number from one check; `search_position` is Search Console's average for the day.
 * - minor: money in the minor unit of its currency (cents for USD, yen for JPY), with the
 *   ISO currency code on the row. Never major units, never without a currency.
 *   The outcomes table enforces this by metric name (the currency check in
 *   supabase/migrations/20270118000000_outcomes.sql): a new money metric needs a migration
 *   that adds it to that check, or its inserts fail.
 *
 * Days are on the source's own calendar: UTC for Markie's own events and position checks,
 * Pacific time for Search Console, the property's time zone for Analytics, and the ad
 * account's time zone for ad results.
 */
export const METRICS = {
  published: { kind: "additive", unit: "count", better: "higher", label: "Published" },
  rank: { kind: "point", unit: "position", better: "lower", label: "Rank for a keyword" },
  search_clicks: { kind: "additive", unit: "count", better: "higher", label: "Clicks from search" },
  search_impressions: { kind: "additive", unit: "count", better: "higher", label: "Times shown in search" },
  search_position: { kind: "point", unit: "position", better: "lower", label: "Average position in search" },
  sessions: { kind: "additive", unit: "count", better: "higher", label: "Visits from search" },
  ad_impressions: { kind: "additive", unit: "count", better: "higher", label: "Times an ad was shown" },
  ad_clicks: { kind: "additive", unit: "count", better: "higher", label: "Ad clicks" },
  ad_spend: { kind: "additive", unit: "minor", better: "lower", label: "Ad spend" },
  // Named so the shape is settled; nothing records these yet.
  conversions: { kind: "additive", unit: "count", better: "higher", label: "Conversions" },
  post_impressions: { kind: "additive", unit: "count", better: "higher", label: "Times a post was seen" },
  post_engagements: { kind: "additive", unit: "count", better: "higher", label: "Reactions to a post" },
} as const satisfies Record<string, { kind: "additive" | "point"; unit: "count" | "position" | "minor"; better: "higher" | "lower"; label: string }>;

export type Metric = keyof typeof METRICS;
export const isMetric = (v: unknown): v is Metric => typeof v === "string" && Object.hasOwn(METRICS, v);

export const ARTIFACT_TYPES = ["article", "ad_plan", "linkedin_post", "facebook_post", "x_post"] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];
export const isArtifactType = (v: unknown): v is ArtifactType => (ARTIFACT_TYPES as readonly unknown[]).includes(v);

export type Source = "markie" | "position_check" | "search_console" | "analytics" | "google_ads" | "meta_ads";

/**
 * An amount in major units ("6.40") as minor units (640) of its currency, or null when the
 * currency is not a known ISO code: money without a known currency is not recorded.
 */
export function toMinorUnits(amount: number | string, currency: string | null | undefined): { value: number; currency: string } | null {
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return null;
  let digits: number;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return null;
  }
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return null;
  return { value: Math.round(n * 10 ** digits), currency };
}
