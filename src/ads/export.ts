import { MATCH_LABELS } from "./limits";
import type { GroupRow, PlanRow } from "./run";

/**
 * The plan as a file for Google Ads Editor's "Import from file". Column names are the ones in
 * Google's "CSV file columns" help page; one row describes one thing (the campaign, an ad
 * group, a keyword, an ad). Everything is Paused, so importing it starts no spending.
 *
 * Not on that help page, and so unproven until a real import: the match-type values "Phrase"
 * and "Exact", and the "Ad type" column.
 */
const COLUMNS = [
  "Campaign",
  "Campaign type",
  "Campaign status",
  "Budget",
  "Networks",
  "Ad group",
  "Ad group status",
  "Keyword",
  "Criterion type",
  "Ad type",
  ...Array.from({ length: 15 }, (_, i) => `Headline ${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `Description ${i + 1}`),
  "Final URL",
  "Status",
] as const;
type Row = Partial<Record<(typeof COLUMNS)[number], string>>;

/** One cell. Quoted when it must be, and never starting with a character a spreadsheet reads as a formula. */
export function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function planToCsv(plan: PlanRow, groups: GroupRow[]): string {
  const campaign = plan.campaign_name;
  const rows: Row[] = [
    { Campaign: campaign, "Campaign type": "Search", "Campaign status": "Paused", Budget: Number(plan.daily_budget).toFixed(2), Networks: "Google Search" },
  ];
  for (const negative of plan.negatives) rows.push({ Campaign: campaign, Keyword: negative, "Criterion type": "Campaign negative" });
  for (const g of groups) {
    rows.push({ Campaign: campaign, "Ad group": g.name, "Ad group status": "Paused" });
    for (const k of g.keywords) rows.push({ Campaign: campaign, "Ad group": g.name, Keyword: k.keyword, "Criterion type": MATCH_LABELS[plan.match_type], Status: "Paused" });
    const ad: Row = { Campaign: campaign, "Ad group": g.name, "Ad type": "Responsive search ad", "Final URL": plan.page_url, Status: "Paused" };
    g.headlines.slice(0, 15).forEach((h, i) => (ad[`Headline ${i + 1}` as keyof Row] = h));
    g.descriptions.slice(0, 4).forEach((d, i) => (ad[`Description ${i + 1}` as keyof Row] = d));
    rows.push(ad);
  }
  return [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => cell(r[c] ?? "")).join(","))].join("\r\n") + "\r\n";
}
