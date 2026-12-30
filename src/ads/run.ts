import type { LanguageModel } from "ai";
import { AD_PLAN_SUBJECT, type Limits, type Prices } from "../budget";
import type { Db, Tx } from "../db/client";
import { runNode } from "../run-node";
import { loadSource } from "../social/run";
import type { KeywordIdea, SeoData } from "../tools/seo-data";
import { adLength, cleanKeyword, cleanLine, DESCRIPTION_MAX, DESCRIPTIONS, HEADLINE_MAX, HEADLINES, type MatchType } from "./limits";
import { buildGroups, checkGroup, knownText, proposeSeeds, writePlan, type Brief } from "./write";

/** Keyword ideas asked for per plan. Each returned keyword costs a little. */
export const KEYWORD_LIMIT = 80;

type Ctx = { db: Db; model: LanguageModel; seoData: SeoData; limits: Limits; prices: Prices; orgId: string; planId: string };

export type PlanRow = {
  id: string;
  status: string;
  review: "draft" | "approved";
  page_url: string;
  offer: string;
  conversion: string;
  daily_budget: string;
  match_type: MatchType;
  campaign_name: string;
  seeds: string[];
  keywords: KeywordIdea[];
  negatives: string[];
  error: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date;
  network: "google" | "meta";
  /** Meta plans: the button under the ad. */
  cta: string | null;
  /** Sending to Google Ads (stage 2). */
  country: string;
  max_cpc: string | null;
  checked_at: Date | null;
  checked_customer: string | null;
  check_error: string | null;
  send_status: "sending" | "sent" | "unconfirmed" | "stopped" | null;
  sent_via: "api" | "practice" | null;
  sent_by: string | null;
  sent_at: Date | null;
  send_error: string | null;
  remote_campaign: string | null;
  remote_customer: string | null;
  remote_account_name: string | null;
  /** Meta: what has been created so far. */
  send_progress: Record<string, unknown> | null;
  /** Results read back from the ad platform (stage 4). */
  results_at: Date | null;
  results_state: "paused" | "running" | "review" | "issues" | "removed" | null;
  results_detail: string | null;
  results_error: string | null;
  results_via: "api" | "practice" | null;
};
export const PLAN_COLUMNS = `id, status, review, page_url, offer, conversion, daily_budget, match_type, campaign_name, seeds, keywords, negatives, error, decided_by, decided_at, created_at, network, cta,
  country, max_cpc, checked_at, checked_customer, check_error, send_status, sent_via, sent_by, sent_at, send_error, remote_campaign, remote_customer, remote_account_name, send_progress,
  results_at, results_state, results_detail, results_error, results_via`;
export type GroupRow = { id: string; plan_id: string; position: number; name: string; keywords: KeywordIdea[]; headlines: string[]; descriptions: string[]; checks: string[]; edited: boolean };
export const GROUP_COLUMNS = `id, plan_id, position, name, keywords, headlines, descriptions, checks, edited`;

/** Plans this organisation asked for in the past 24 hours. */
export async function plansToday(tx: Tx): Promise<number> {
  const [row] = await tx.query<{ n: number }>(`select count(*)::int as n from ad_plans where created_at > now() - interval '24 hours' and status <> 'failed'`);
  return row.n;
}

const briefOf = (plan: { page_url: string; offer: string; conversion: string }): Brief => ({ pageUrl: plan.page_url, offer: plan.offer, conversion: plan.conversion });

async function loadPlan({ db, orgId, planId }: Pick<Ctx, "db" | "orgId" | "planId">) {
  return db.withOrg(orgId, async (tx) => {
    const [plan] = await tx.query<PlanRow>(`select ${PLAN_COLUMNS} from ad_plans where id = $1`, [planId]);
    if (!plan) throw new Error(`ad plan ${planId} not found`);
    const source = await loadSource(tx);
    if (!source) throw new Error("The product profile was removed while the plan was being made.");
    return { plan, source };
  });
}

/** Step 1, one model call: the search terms keyword research starts from. "ok", or why the budget gate stopped it. */
export async function seedStep(ctx: Ctx): Promise<"ok" | string> {
  const { db, orgId, planId } = ctx;
  const { plan, source } = await loadPlan(ctx);
  if (plan.seeds.length) return "ok"; // a step that runs twice
  const outcome = await runNode({ db, orgId, runId: planId, subject: AD_PLAN_SUBJECT, prices: ctx.prices, limits: ctx.limits }, { name: "ads-seeds", runStatus: "researching" }, async () => {
    const { seeds, usage } = await proposeSeeds(source, briefOf(plan), ctx);
    const clean = [...new Set(seeds.map((s) => cleanKeyword(s)).filter((s): s is string => s !== null))];
    if (clean.length === 0) throw new Error("No usable search terms came back.");
    await db.withOrg(orgId, (tx) => tx.query(`update ad_plans set seeds = $2::text::jsonb, updated_at = now() where id = $1`, [planId, JSON.stringify(clean)]));
    return { artifact: null, usage };
  });
  return outcome.halted ?? "ok";
}

/** Step 2, no model: what people search around those terms, how often, and what a click costs. */
export async function keywordStep(ctx: Ctx): Promise<number> {
  const { db, orgId, planId, seoData } = ctx;
  const { plan } = await loadPlan(ctx);
  if (plan.keywords.length) return plan.keywords.length;
  const ideas = await seoData.keywordIdeas(plan.seeds, KEYWORD_LIMIT);
  const seen = new Set<string>();
  const keywords: KeywordIdea[] = [];
  for (const idea of ideas) {
    const keyword = cleanKeyword(idea.keyword);
    if (!keyword || seen.has(keyword) || !(idea.volume > 0)) continue;
    seen.add(keyword);
    keywords.push({ ...idea, keyword });
  }
  if (keywords.length === 0) throw new Error("No keywords with searches were found for this offer. Describe the offer in other words and try again.");
  await db.withOrg(orgId, (tx) => tx.query(`update ad_plans set keywords = $2::text::jsonb, updated_at = now() where id = $1`, [planId, JSON.stringify(keywords)]));
  return keywords.length;
}

/** Step 3, one model call: ad groups and their ads. What comes back is held to the keyword list and Google's limits in code. */
export async function writeStep(ctx: Ctx): Promise<"ok" | string> {
  const { db, orgId, planId } = ctx;
  const { plan, source } = await loadPlan(ctx);
  const outcome = await runNode({ db, orgId, runId: planId, subject: AD_PLAN_SUBJECT, prices: ctx.prices, limits: ctx.limits }, { name: "ads-plan", runStatus: "writing" }, async () => {
    const brief = briefOf(plan);
    const { plan: raw, usage } = await writePlan(source, brief, plan.keywords, ctx);
    const groups = buildGroups(raw, plan.keywords);
    if (groups.length === 0) throw new Error("The plan did not come back in a usable shape.");
    const known = knownText(source, brief);
    const negatives = [...new Set(raw.negatives.map((n) => cleanKeyword(n)).filter((n): n is string => n !== null))].slice(0, 10);
    await db.withOrg(orgId, async (tx) => {
      await tx.query(`delete from ad_groups where plan_id = $1`, [planId]);
      for (const [i, g] of groups.entries()) {
        await tx.query(
          `insert into ad_groups (org_id, plan_id, position, name, keywords, headlines, descriptions, checks)
           values ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::text::jsonb, $8::text::jsonb)`,
          [orgId, planId, i + 1, g.name, JSON.stringify(g.keywords), JSON.stringify(g.headlines), JSON.stringify(g.descriptions), JSON.stringify(checkGroup(g, known))],
        );
      }
      await tx.query(`update ad_plans set negatives = $2::text::jsonb, updated_at = now() where id = $1`, [planId, JSON.stringify(negatives)]);
    });
    return { artifact: null, usage };
  });
  return outcome.halted ?? "ok";
}

export async function finishPlan({ db, orgId, planId }: Pick<Ctx, "db" | "orgId" | "planId">, stopped: string | null) {
  if (stopped) throw new Error(stopped === "budget_exceeded" ? "The budget for one plan ran out before it was finished." : `The plan stopped: ${stopped}`);
  await db.withOrg(orgId, (tx) => tx.query(`update ad_plans set status = 'completed', completed_at = now(), updated_at = now() where id = $1`, [planId]));
}

export async function markPlanFailed({ db, orgId, planId }: Pick<Ctx, "db" | "orgId" | "planId">, error: string) {
  await db.withOrg(orgId, (tx) => tx.query(`update ad_plans set status = 'failed', error = $2, updated_at = now() where id = $1`, [planId, error]));
}

const linesOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(Boolean);

export type EditOutcome = "ok" | "not-found" | "headline-long" | "description-long" | "headline-count" | "description-count";

/**
 * A person's own ad text for a group, one line each. Refused, not trimmed, when a line is over
 * Google's limit: cutting a sentence short would change what it says. An edit takes the plan's approval back.
 */
export async function saveGroupText(tx: Tx, groupId: string, input: { headlines: string; descriptions: string }): Promise<EditOutcome> {
  const headlines = [...new Set(linesOf(input.headlines))];
  const descriptions = [...new Set(linesOf(input.descriptions))];
  if (headlines.some((h) => adLength(h) > HEADLINE_MAX)) return "headline-long";
  if (descriptions.some((d) => adLength(d) > DESCRIPTION_MAX)) return "description-long";
  if (headlines.length < HEADLINES.min || headlines.length > HEADLINES.max) return "headline-count";
  if (descriptions.length < DESCRIPTIONS.min || descriptions.length > DESCRIPTIONS.max) return "description-count";
  const [found] = await tx.query<{ plan_id: string; page_url: string; offer: string; conversion: string }>(
    `select g.plan_id, p.page_url, p.offer, p.conversion from ad_groups g join ad_plans p on p.id = g.plan_id where g.id = $1 and p.status = 'completed'`,
    [groupId],
  );
  if (!found) return "not-found";
  const source = await loadSource(tx);
  const checks = source ? checkGroup({ headlines, descriptions }, knownText(source, briefOf(found))) : [];
  await tx.query(`update ad_groups set headlines = $2::text::jsonb, descriptions = $3::text::jsonb, checks = $4::text::jsonb, edited = true, updated_at = now() where id = $1`, [
    groupId,
    JSON.stringify(headlines),
    JSON.stringify(descriptions),
    JSON.stringify(checks),
  ]);
  await tx.query(`update ad_plans set review = 'draft', decided_by = null, decided_at = null, updated_at = now() where id = $1`, [found.plan_id]);
  return "ok";
}

/** Takes one keyword out of a group. The last keyword stays: a group without keywords shows no ad. */
export async function removeKeyword(tx: Tx, groupId: string, keyword: string): Promise<"ok" | "not-found" | "last"> {
  const [group] = await tx.query<{ plan_id: string; keywords: KeywordIdea[] }>(
    `select g.plan_id, g.keywords from ad_groups g join ad_plans p on p.id = g.plan_id where g.id = $1 and p.status = 'completed'`,
    [groupId],
  );
  if (!group || !group.keywords.some((k) => k.keyword === keyword)) return "not-found";
  if (group.keywords.length === 1) return "last";
  await tx.query(`update ad_groups set keywords = $2::text::jsonb, edited = true, updated_at = now() where id = $1`, [groupId, JSON.stringify(group.keywords.filter((k) => k.keyword !== keyword))]);
  await tx.query(`update ad_plans set review = 'draft', decided_by = null, decided_at = null, updated_at = now() where id = $1`, [group.plan_id]);
  return "ok";
}

/** Removes a whole ad group. The last one stays. */
export async function removeGroup(tx: Tx, groupId: string): Promise<"ok" | "not-found" | "last"> {
  const [group] = await tx.query<{ plan_id: string; n: number }>(
    `select g.plan_id, (select count(*) from ad_groups o where o.plan_id = g.plan_id)::int as n
       from ad_groups g join ad_plans p on p.id = g.plan_id where g.id = $1 and p.status = 'completed'`,
    [groupId],
  );
  if (!group) return "not-found";
  if (group.n === 1) return "last";
  await tx.query(`delete from ad_groups where id = $1`, [groupId]);
  await tx.query(`update ad_plans set review = 'draft', decided_by = null, decided_at = null, updated_at = now() where id = $1`, [group.plan_id]);
  return "ok";
}

/** Records a person's decision about a finished plan. Approving runs nothing: it only allows the download. */
export async function setPlanReview(tx: Tx, planId: string, review: "draft" | "approved", by: string): Promise<"ok" | "not-found"> {
  const rows = await tx.query<{ id: string }>(
    `update ad_plans set review = $2, decided_by = $3, decided_at = now(), updated_at = now()
      where id = $1 and status = 'completed' and exists (select 1 from ad_groups g where g.plan_id = ad_plans.id) returning id`,
    [planId, review, by],
  );
  return rows.length ? "ok" : "not-found";
}

export async function loadPlanWithGroups(tx: Tx, planId: string): Promise<{ plan: PlanRow; groups: GroupRow[] } | null> {
  const [plan] = await tx.query<PlanRow>(`select ${PLAN_COLUMNS} from ad_plans where id = $1 and network = 'google'`, [planId]);
  if (!plan) return null;
  return { plan, groups: await tx.query<GroupRow>(`select ${GROUP_COLUMNS} from ad_groups where plan_id = $1 order by position`, [planId]) };
}

/** Clicks a day the budget could buy at the keywords' average price. A rough guide, not a promise. */
export function estimateClicks(dailyBudget: number, groups: Pick<GroupRow, "keywords">[]): { clicks: number; avgCpc: number } | null {
  const prices = groups.flatMap((g) => g.keywords.map((k) => k.cpc)).filter((c): c is number => typeof c === "number" && c > 0);
  if (prices.length === 0) return null;
  const avgCpc = prices.reduce((a, b) => a + b, 0) / prices.length;
  return { clicks: Math.floor(dailyBudget / avgCpc), avgCpc };
}
