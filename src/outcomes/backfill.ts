import type { Tx } from "../db/client";
import { attributeUrl, loadArticleIndex, normalizeUrl } from "./attribute";
import { toMinorUnits } from "./metrics";
import { recordOutcomes, targetOf, type OutcomeInput } from "./store";

export type SyncReport = { written: number; unattributed: number; skipped: { moneyWithoutCurrency: number } };

const POSTS = [
  { type: "linkedin_post", table: "linkedin_posts" },
  { type: "facebook_post", table: "facebook_posts" },
  { type: "x_post", table: "x_posts" },
] as const;

/**
 * Runs syncOutcomes only when something measurable happened after the last recording: a position
 * check, a publication or a post. One cheap query otherwise, so it can run on every brain pass.
 * Ad results are not looked at here; "Update outcomes" brings those in.
 */
export async function syncOutcomesIfStale(tx: Tx, orgId: string): Promise<boolean> {
  const [{ stale }] = await tx.query<{ stale: boolean }>(
    `select coalesce(greatest(
              (select max(checked_at) from keyword_positions where position is not null),
              (select max(published_at) from publications),
              (select max(decided_at) from linkedin_posts where status = 'posted' and posted_via in ('api', 'manual')),
              (select max(decided_at) from facebook_posts where status = 'posted' and posted_via in ('api', 'manual')),
              (select max(decided_at) from x_posts where status = 'posted' and posted_via in ('api', 'manual'))
            ) > coalesce((select max(recorded_at) from outcomes where source in ('markie', 'position_check')), '-infinity'), false) as stale`,
  );
  if (stale) await syncOutcomes(tx, orgId);
  return stale;
}

/**
 * Brings outcomes up to date from what Markie already holds: publication dates, position
 * checks and ad results. Reads only Markie's own tables, calls nothing outside and no model,
 * and can be run any number of times (each measurement replaces itself).
 * Practice posts and practice ad results are not outcomes: nothing real happened.
 */
export async function syncOutcomes(tx: Tx, orgId: string): Promise<SyncReport> {
  const rows: OutcomeInput[] = [];
  const report: SyncReport = { written: 0, unattributed: 0, skipped: { moneyWithoutCurrency: 0 } };
  const index = await loadArticleIndex(tx);

  // 1. Things that went out: one "published" on the day it happened.
  const published = await tx.query<{ run_id: string; day: string; url: string }>(
    `select run_id, to_char(min(published_at) at time zone 'UTC', 'YYYY-MM-DD') as day, min(url) as url from publications group by run_id`,
  );
  for (const p of published) rows.push({ target: { artifactType: "article", artifactId: p.run_id }, metric: "published", day: p.day, source: "markie", value: 1, detail: { url: p.url } });
  for (const { type, table } of POSTS) {
    const posted = await tx.query<{ id: string; day: string; posted_via: string }>(
      `select id, to_char(decided_at at time zone 'UTC', 'YYYY-MM-DD') as day, posted_via from ${table}
        where status = 'posted' and posted_via in ('api', 'manual') and decided_at is not null`,
    );
    for (const p of posted) rows.push({ target: { artifactType: type, artifactId: p.id }, metric: "published", day: p.day, source: "markie", value: 1, detail: { via: p.posted_via } });
  }

  // 2. Rank for a tracked keyword, given to the article whose address ranked. The last check of a day stands.
  const ranks = await tx.query<{ keyword_id: string; keyword: string; position: number; url: string | null; day: string }>(
    `select distinct on (p.keyword_id, (p.checked_at at time zone 'UTC')::date)
            p.keyword_id, k.keyword, p.position, p.url, to_char(p.checked_at at time zone 'UTC', 'YYYY-MM-DD') as day
       from keyword_positions p join tracked_keywords k on k.id = p.keyword_id
      where p.position is not null
      order by p.keyword_id, (p.checked_at at time zone 'UTC')::date, p.checked_at desc`,
  );
  for (const r of ranks) {
    const address = normalizeUrl(r.url);
    const { target, detail } = targetOf(attributeUrl(index, r.url), address ? `url:${address}` : `keyword:${r.keyword_id}`);
    rows.push({ target, metric: "rank", dimension: r.keyword, day: r.day, source: "position_check", value: r.position, detail: { ...detail, keyword: r.keyword, url: address } });
  }

  // 3. Ad results read from the real network, in the currency of the account the campaign is in.
  const days = await tx.query<{ plan_id: string; network: string; day: string; impressions: string; clicks: string; spend: string; currency: string | null }>(
    `select d.plan_id, p.network, to_char(d.day, 'YYYY-MM-DD') as day, d.impressions, d.clicks, d.spend,
            case when p.network = 'meta'
                 then (select m.currency from meta_ads_connections m where m.account_id = p.remote_customer)
                 else (select g.currency from google_ads_connections g where g.customer_id = p.remote_customer) end as currency
       from ad_result_days d join ad_plans p on p.id = d.plan_id
      where p.results_via = 'api'`,
  );
  for (const d of days) {
    const base = { target: { artifactType: "ad_plan" as const, artifactId: d.plan_id }, day: d.day, source: d.network === "meta" ? ("meta_ads" as const) : ("google_ads" as const) };
    rows.push({ ...base, metric: "ad_impressions", value: Number(d.impressions) });
    rows.push({ ...base, metric: "ad_clicks", value: Number(d.clicks) });
    const money = toMinorUnits(d.spend, d.currency);
    if (money) rows.push({ ...base, metric: "ad_spend", value: money.value, currency: money.currency });
    else report.skipped.moneyWithoutCurrency++;
  }

  report.written = await recordOutcomes(tx, orgId, rows);
  report.unattributed = rows.filter((r) => "unattributed" in r.target).length;
  return report;
}
