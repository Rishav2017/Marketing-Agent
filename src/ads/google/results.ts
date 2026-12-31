import { decrypt } from "../../google/crypto";
import { label, num, practiceReading, refreshResults, type Part, type Reading, type RefreshOutcome, type State } from "../results";
import type { GoogleAdsApi } from "../../tools/google-ads";
import { findAccount, type SendCtx } from "./send";

type Auth = { refreshToken: string; customerId: string; loginId: string | null };
type Row = {
  campaign?: { status?: unknown; primaryStatus?: unknown };
  segments?: { date?: unknown };
  metrics?: { impressions?: unknown; clicks?: unknown; costMicros?: unknown };
  adGroup?: { id?: unknown; name?: unknown };
  adGroupCriterion?: { criterionId?: unknown; keyword?: { text?: unknown } };
};

const METRICS = "metrics.impressions, metrics.clicks, metrics.cost_micros";
/** Cost arrives in millionths of the account's currency. Rates are worked out here from the counts, not read. */
const figures = (r: Row) => ({ impressions: num(r.metrics?.impressions), clicks: num(r.metrics?.clicks), spend: num(r.metrics?.costMicros) / 1_000_000 });

/** The four questions asked of Google Ads about one campaign. Only numbers and dates go into them. */
export function googleQueries(campaignId: string, since: string, until: string) {
  if (!/^\d{1,20}$/.test(campaignId) || !/^\d{4}-\d\d-\d\d$/.test(since) || !/^\d{4}-\d\d-\d\d$/.test(until)) throw new Error("not a campaign and a date range");
  const when = `campaign.id = ${campaignId} AND segments.date BETWEEN '${since}' AND '${until}'`;
  return {
    // No dates here: a campaign with no activity is still returned (Reporting > Zero metrics).
    status: `SELECT campaign.id, campaign.status, campaign.primary_status FROM campaign WHERE campaign.id = ${campaignId}`,
    days: `SELECT segments.date, ${METRICS} FROM campaign WHERE ${when}`,
    groups: `SELECT ad_group.id, ad_group.name, ${METRICS} FROM ad_group WHERE ${when}`,
    keywords: `SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ${METRICS} FROM keyword_view WHERE ${when}`,
  };
}

/** Reads one campaign's status and its last 30 days. Four read requests; nothing is changed. */
export async function readGoogle(api: GoogleAdsApi, auth: Auth, campaign: string, window: { since: string; until: string }): Promise<Reading> {
  const q = googleQueries(campaign.split("/").pop() ?? "", window.since, window.until);
  const ask = (query: string) => api.search({ ...auth, query }) as Promise<Row[]>;
  const [found] = await ask(q.status);
  // Not in the account any more: there is nothing further to read.
  if (!found?.campaign || found.campaign.status === "REMOVED") return { state: "removed", detail: null, days: [], parts: [] };
  const state: State = found.campaign.status === "ENABLED" ? "running" : "paused";
  const primary = typeof found.campaign.primaryStatus === "string" ? found.campaign.primaryStatus : null;

  const days = (await ask(q.days)).flatMap((r) => (typeof r.segments?.date === "string" && /^\d{4}-\d\d-\d\d$/.test(r.segments.date) ? [{ day: r.segments.date, ...figures(r) }] : []));
  const parts: Part[] = [];
  for (const r of await ask(q.groups)) {
    const id = String(r.adGroup?.id ?? "");
    if (/^\d+$/.test(id)) parts.push({ kind: "group", ref: id, label: label(r.adGroup?.name, `Ad group ${id}`), ...figures(r) });
  }
  for (const r of await ask(q.keywords)) {
    const ref = `${r.adGroup?.id ?? ""}~${r.adGroupCriterion?.criterionId ?? ""}`;
    if (/^\d+~\d+$/.test(ref)) parts.push({ kind: "keyword", ref, label: label(r.adGroupCriterion?.keyword?.text, "A keyword"), ...figures(r) });
  }
  // Google's own word for how the campaign is serving, such as ELIGIBLE or NOT_ELIGIBLE, shown beside ours.
  return { state, detail: primary && primary !== "UNKNOWN" && primary !== "UNSPECIFIED" ? primary.toLowerCase().replace(/_/g, " ") : null, days, parts };
}

/** Reads and stores how a plan sent to Google Ads is doing. */
export function refreshGoogleResults(ctx: SendCtx, orgId: string, planId: string, now?: Date): Promise<RefreshOutcome> {
  return refreshResults(ctx.db, { orgId, planId, network: "google", practice: Boolean(ctx.practice), now }, async (tx, plan, window) => {
    const conn = await findAccount(tx, ctx);
    if (typeof conn === "string") return conn;
    const signInLost = (t: typeof tx) => t.query(`update google_ads_connections set invalid = true`);
    if (ctx.practice) {
      const groups = await tx.query<{ id: string; name: string; keywords: { keyword: string }[] }>(`select id, name, keywords from ad_groups where plan_id = $1 order by position`, [planId]);
      const parts = groups.flatMap((g) => [{ kind: "group" as const, ref: g.id, label: g.name }, ...g.keywords.map((k, i) => ({ kind: "keyword" as const, ref: `${g.id}~${i}`, label: k.keyword }))]);
      return { read: async () => practiceReading(planId, window.days, parts), signInLost };
    }
    // The campaign lives in the account it was created in, whatever is connected now.
    if (!plan.remote_campaign || plan.remote_customer !== conn.customer_id) return "other-account";
    const auth = { refreshToken: decrypt(conn.refresh_token_enc, ctx.encryptionKey), customerId: conn.customer_id, loginId: conn.login_customer_id };
    return { read: () => readGoogle(ctx.api, auth, plan.remote_campaign!, window), signInLost };
  });
}
