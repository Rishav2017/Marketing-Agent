import { AdsRefused } from "../../tools/google-ads";
import { num, practiceReading, refreshResults, type Part, type Reading, type RefreshOutcome, type State } from "../results";
import type { MetaAdsApi } from "../../tools/meta-ads";
import { findAccount, tokenOf, type MetaSendCtx, type Progress } from "./send";

/** Meta's campaign statuses (Campaign reference, `effective_status`), as Markie reads them. */
const STATE: Record<string, State> = { ACTIVE: "running", PAUSED: "paused", DELETED: "removed", ARCHIVED: "removed", IN_PROCESS: "review", WITH_ISSUES: "issues" };
/** Meta's code for a request it cannot make sense of, which is what asking for an object that is gone gets. */
const NO_SUCH_OBJECT = "100";

type Insight = { date_start?: unknown; ad_id?: unknown; spend?: unknown; impressions?: unknown; inline_link_clicks?: unknown };
const rows = (body: Record<string, unknown>) => (Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : []);
/** Clicks are link clicks: the ones that go to the page. Spend is already in the account's currency. */
const figures = (r: Insight) => ({ impressions: num(r.impressions), clicks: num(r.inline_link_clicks), spend: num(r.spend) });

/**
 * Reads one campaign's status, its ads' review status and its last 30 days. Four read requests;
 * nothing is changed. `names` gives each of the campaign's ads the name it has in Markie.
 */
export async function readMeta(api: MetaAdsApi, token: string, campaignId: string, window: { since: string; until: string }, names: Map<string, string>): Promise<Reading> {
  if (!/^\d{1,30}$/.test(campaignId)) throw new AdsRefused("That is not a Meta campaign.");
  let campaign: Record<string, unknown>;
  try {
    campaign = await api.get(token, campaignId, { fields: "effective_status" });
  } catch (err) {
    if (err instanceof AdsRefused && err.reason === NO_SUCH_OBJECT) return { state: "removed", detail: null, days: [], parts: [] };
    throw err;
  }
  const state = STATE[String(campaign.effective_status)] ?? "paused";
  if (state === "removed") return { state, detail: null, days: [], parts: [] };

  const ads = rows(await api.get(token, `${campaignId}/ads`, { fields: "id,effective_status", limit: "50" }));
  const count = (status: string) => ads.filter((a) => a.effective_status === status).length;
  const [reviewing, rejected] = [count("PENDING_REVIEW"), count("DISAPPROVED")];
  const detail = [rejected && `${rejected} of ${ads.length} ads rejected by Meta`, reviewing && `${reviewing} of ${ads.length} ads still in Meta’s review`].filter(Boolean).join(", ") || null;

  const range = { time_range: JSON.stringify({ since: window.since, until: window.until }), limit: "100" };
  const days = rows(await api.get(token, `${campaignId}/insights`, { fields: "spend,impressions,inline_link_clicks", time_increment: "1", ...range })).flatMap((r: Insight) =>
    typeof r.date_start === "string" && /^\d{4}-\d\d-\d\d$/.test(r.date_start) ? [{ day: r.date_start, ...figures(r) }] : [],
  );
  const parts: Part[] = rows(await api.get(token, `${campaignId}/insights`, { level: "ad", fields: "ad_id,spend,impressions,inline_link_clicks", ...range })).flatMap((r: Insight) => {
    const id = String(r.ad_id ?? "");
    return /^\d+$/.test(id) ? [{ kind: "ad" as const, ref: id, label: names.get(id) ?? `Ad ${id}`, ...figures(r) }] : [];
  });
  return { state: rejected ? "issues" : state, detail, days, parts };
}

/** Reads and stores how a plan created in Meta is doing. */
export function refreshMetaResults(ctx: MetaSendCtx, orgId: string, planId: string, now?: Date): Promise<RefreshOutcome> {
  return refreshResults(ctx.db, { orgId, planId, network: "meta", practice: Boolean(ctx.practice), now }, async (tx, plan, window) => {
    const conn = await findAccount(tx, ctx);
    if (typeof conn === "string") return conn;
    const signInLost = (t: typeof tx) => t.query(`update meta_ads_connections set invalid = true`);
    const variations = await tx.query<{ id: string; position: number }>(`select id, position from meta_ads where plan_id = $1 order by position`, [planId]);
    if (ctx.practice) return { read: async () => practiceReading(planId, window.days, variations.map((v) => ({ kind: "ad" as const, ref: v.id, label: `Variation ${v.position}` }))), signInLost };
    // The campaign lives in the account it was created in, whatever is connected now.
    if (!plan.remote_campaign || plan.remote_customer !== conn.account_id) return "other-account";
    const made = (plan.send_progress as Progress | null)?.ads ?? {};
    const names = new Map(variations.flatMap((v) => (made[v.id]?.ad ? [[made[v.id].ad!, `Variation ${v.position}`] as const] : [])));
    return { read: () => readMeta(ctx.api, tokenOf(ctx, conn), plan.remote_campaign!, window, names), signInLost };
  });
}
