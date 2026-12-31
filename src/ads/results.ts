import { createHash } from "node:crypto";
import type { Db, Tx } from "../db/client";
import { AdsRefused } from "../tools/google-ads";
import { PLAN_COLUMNS, type PlanRow } from "./run";

/** How many days of results are read, counting today. */
export const WINDOW_DAYS = 30;
/** The least time between two reads of one campaign. */
export const REFRESH_MINUTES = 15;

export type Day = { day: string; impressions: number; clicks: number; spend: number };
export type Part = { kind: "group" | "keyword" | "ad"; ref: string; label: string; impressions: number; clicks: number; spend: number };
/** Whether the campaign is on, as Markie reads the platform's status. */
export type State = "paused" | "running" | "review" | "issues" | "removed";
/** One read of a campaign: its status and its numbers for the window. */
export type Reading = { state: State; detail: string | null; days: Day[]; parts: Part[] };

/**
 * The days asked for: the last 30, today included, as dates. The platforms count days in the ad
 * account's time zone, which Markie does not know, so the edges can be off by part of a day.
 */
export function windowOf(now: Date): { since: string; until: string; days: string[] } {
  const days = Array.from({ length: WINDOW_DAYS }, (_, i) => new Date(now.getTime() - (WINDOW_DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  return { since: days[0], until: days[days.length - 1], days };
}

/** A count or an amount from a platform. They arrive as strings; anything that is not a plain number counts as nothing. */
export const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
/** A name from a platform: shown as text, never used for anything else. */
export const label = (v: unknown, fallback: string) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 120) : "") || fallback;

const rate = (p: { clicks: number; impressions: number }) => (p.impressions > 0 ? p.clicks / p.impressions : 0);
const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
const KIND = { group: "ad group", keyword: "keyword", ad: "variation" } as const;

/** Below these, a part has too little data to say anything about. */
export const ENOUGH = { shownNoClicks: 300, toCompare: 500, clicksToCompare: 10 };

/**
 * Plain observations from the numbers, by rule. No model writes these. Nothing is said about a
 * part until it has been shown often enough for the difference to mean something.
 */
export function resultNotes(r: { state: State | null; days: Day[]; parts: Part[] }): string[] {
  const shown = r.days.reduce((n, d) => n + d.impressions, 0);
  const notes: string[] = [];
  if (r.state === "running" && shown === 0) notes.push("It is switched on but has not been shown yet. A new campaign can take a day or more to start, and ads still in review do not run.");
  for (const kind of ["keyword", "ad", "group"] as const) {
    const parts = r.parts.filter((p) => p.kind === kind);
    for (const p of parts) if (p.impressions >= ENOUGH.shownNoClicks && p.clicks === 0) notes.push(`The ${KIND[kind]} “${p.label}” was shown ${p.impressions.toLocaleString("en-US")} times with no clicks.`);
    const known = parts.filter((p) => p.impressions >= ENOUGH.toCompare).sort((a, b) => rate(b) - rate(a));
    const [best, worst] = [known[0], known[known.length - 1]];
    if (known.length >= 2 && best.clicks >= ENOUGH.clicksToCompare && rate(best) >= 2 * rate(worst))
      notes.push(`The ${KIND[kind]} “${best.label}” is clicked ${pct(rate(best))} of the times it is shown, against ${pct(rate(worst))} for “${worst.label}”.`);
  }
  if (shown > 0 && notes.length === 0 && r.parts.every((p) => p.impressions < ENOUGH.toCompare)) notes.push("Too little data yet to compare the parts of this campaign.");
  return notes.slice(0, 5);
}

/**
 * Practice mode: made-up numbers for trying the screen. They come from the plan's id alone (the
 * same every time), not from any platform, and are stored marked as practice.
 */
export function practiceReading(planId: string, days: string[], parts: Pick<Part, "kind" | "ref" | "label">[]): Reading {
  let seed = createHash("sha256").update(planId).digest().readUInt32BE(0);
  const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const made = days.map((day) => {
    const impressions = 200 + Math.floor(next() * 700);
    const clicks = Math.floor(impressions * (0.02 + next() * 0.03));
    return { day, impressions, clicks, spend: Math.round(clicks * (0.4 + next() * 0.8) * 100) / 100 };
  });
  const total = made.reduce((t, d) => ({ impressions: t.impressions + d.impressions, clicks: t.clicks + d.clicks, spend: t.spend + d.spend }), { impressions: 0, clicks: 0, spend: 0 });
  const share = (kind: Part["kind"]) => {
    const of = parts.filter((p) => p.kind === kind);
    const weights = of.map(() => 0.2 + next());
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    return of.map((p, i) => {
      const w = weights[i] / sum;
      return { ...p, impressions: Math.floor(total.impressions * w), clicks: Math.floor(total.clicks * w * (0.5 + next())), spend: Math.round(total.spend * w * 100) / 100 };
    });
  };
  return { state: "running", detail: null, days: made, parts: [...share("group"), ...share("keyword"), ...share("ad")] };
}

/** Replaces the plan's stored results with this read. Days the platform left out are stored as zeros. */
async function saveReading(tx: Tx, orgId: string, planId: string, reading: Reading, days: string[], via: "api" | "practice") {
  const byDay = new Map(reading.days.map((d) => [d.day, d]));
  const rows = days.map((day) => byDay.get(day) ?? { day, impressions: 0, clicks: 0, spend: 0 });
  await tx.query(`delete from ad_result_days where plan_id = $1`, [planId]);
  await tx.query(`delete from ad_result_parts where plan_id = $1`, [planId]);
  await tx.query(
    `insert into ad_result_days (plan_id, org_id, day, impressions, clicks, spend)
     select $1, $2, (r->>'day')::date, (r->>'impressions')::bigint, (r->>'clicks')::bigint, (r->>'spend')::numeric from jsonb_array_elements($3::text::jsonb) r`,
    [planId, orgId, JSON.stringify(rows.map((d) => ({ ...d, impressions: Math.round(d.impressions), clicks: Math.round(d.clicks), spend: d.spend.toFixed(2) })))],
  );
  const parts = [...new Map(reading.parts.map((p) => [`${p.kind}:${p.ref}`, p])).values()].slice(0, 500);
  await tx.query(
    `insert into ad_result_parts (plan_id, org_id, kind, ref, label, impressions, clicks, spend)
     select $1, $2, r->>'kind', r->>'ref', r->>'label', (r->>'impressions')::bigint, (r->>'clicks')::bigint, (r->>'spend')::numeric from jsonb_array_elements($3::text::jsonb) r`,
    [planId, orgId, JSON.stringify(parts.map((p) => ({ ...p, impressions: Math.round(p.impressions), clicks: Math.round(p.clicks), spend: p.spend.toFixed(2) })))],
  );
  await tx.query(`update ad_plans set results_at = now(), results_state = $2, results_detail = $3, results_error = null, results_via = $4 where id = $1`, [planId, reading.state, reading.detail?.slice(0, 200) ?? null, via]);
}

export type StoredResults = { days: Day[]; parts: Part[] };
export async function loadResults(tx: Tx, planId: string): Promise<StoredResults> {
  const days = await tx.query<{ day: string; impressions: string; clicks: string; spend: string }>(`select to_char(day, 'YYYY-MM-DD') as day, impressions, clicks, spend from ad_result_days where plan_id = $1 order by day`, [planId]);
  const parts = await tx.query<{ kind: Part["kind"]; ref: string; label: string; impressions: string; clicks: string; spend: string }>(
    `select kind, ref, label, impressions, clicks, spend from ad_result_parts where plan_id = $1 order by spend desc, impressions desc, label`,
    [planId],
  );
  const n = <T extends { impressions: string; clicks: string; spend: string }>(r: T) => ({ ...r, impressions: Number(r.impressions), clicks: Number(r.clicks), spend: Number(r.spend) });
  return { days: days.map(n), parts: parts.map(n) };
}

export type RefreshOutcome = "ok" | "not-found" | "too-soon" | "not-connected" | "expired" | "other-account" | "refused" | "no-answer";
/** What a network needs to read one plan: why it cannot, or how to. `signInLost` marks the connection as needing a new sign-in. */
export type Reader = { read: () => Promise<Reading>; signInLost: (tx: Tx) => Promise<unknown> };

/**
 * Reads how a sent plan's campaign is doing and stores it. Read-only: nothing in the ad account
 * changes. One read per plan every 15 minutes. A failed read keeps the last good numbers and
 * records why, and may be tried again at once.
 */
export async function refreshResults(
  db: Db,
  args: { orgId: string; planId: string; network: "google" | "meta"; practice: boolean; now?: Date },
  prepare: (tx: Tx, plan: PlanRow, days: ReturnType<typeof windowOf>) => Promise<Reader | "not-connected" | "expired" | "other-account">,
): Promise<RefreshOutcome> {
  const now = args.now ?? new Date();
  const window = windowOf(now);
  const claimed = await db.withOrg(args.orgId, async (tx) => {
    const [plan] = await tx.query<PlanRow>(`select ${PLAN_COLUMNS} from ad_plans where id = $1 and network = $2 and send_status = 'sent'`, [args.planId, args.network]);
    if (!plan) return "not-found" as const;
    // A practice send is in no ad account, and a real one is never given made-up numbers.
    if ((plan.sent_via === "practice") !== args.practice) return "not-connected" as const;
    const reader = await prepare(tx, plan, window);
    if (typeof reader === "string") return reader;
    const got = await tx.query<{ id: string }>(
      `update ad_plans set results_tried_at = $2 where id = $1 and (results_tried_at is null or results_tried_at <= $2::timestamptz - make_interval(mins => $3::int)) returning id`,
      [args.planId, now, REFRESH_MINUTES],
    );
    return got.length ? reader : ("too-soon" as const);
  });
  if (typeof claimed === "string") return claimed;

  let reading: Reading;
  try {
    reading = await claimed.read();
  } catch (err) {
    const refused = err instanceof AdsRefused ? err : null;
    await db.withOrg(args.orgId, async (tx) => {
      await tx.query(`update ad_plans set results_error = $2, results_tried_at = null where id = $1`, [args.planId, String(refused?.message ?? "The ad platform did not answer.").slice(0, 400)]);
      if (refused?.signInNeeded) await claimed.signInLost(tx);
    });
    return refused?.signInNeeded ? "expired" : refused ? "refused" : "no-answer";
  }
  await db.withOrg(args.orgId, (tx) => saveReading(tx, args.orgId, args.planId, reading, window.days, args.practice ? "practice" : "api"));
  return "ok";
}
