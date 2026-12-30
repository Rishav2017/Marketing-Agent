import { start } from "workflow/api";
import { z } from "zod";
import { MATCH_TYPES } from "@/src/ads/limits";
import { markPlanFailed, plansToday } from "@/src/ads/run";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { loadSource } from "@/src/social/run";
import { adsPlanWorkflow } from "@/workflows/ads-plan";

/** The page the ads send people to. https only; Markie never opens it. */
export const pageUrl = z
  .string()
  .trim()
  .max(500)
  .transform((raw, ctx) => {
    const value = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!URL.canParse(value)) return ctx.addIssue("not an address"), z.NEVER;
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname.includes(".") || url.username || url.password) return ctx.addIssue("not a public https address"), z.NEVER;
    url.hash = "";
    return url.toString();
  });

export const AdsPlanInput = z.object({
  pageUrl,
  // What that page offers, in the person's words. The agent writes from this and the product profile.
  offer: z.string().trim().min(10).max(600),
  // What counts as a result: "book a demo", "start a free trial".
  conversion: z.string().trim().min(3).max(200),
  dailyBudget: z.coerce.number().min(1).max(10000),
  matchType: z.enum(MATCH_TYPES).default("phrase"),
});
export type AdsPlanInput = z.infer<typeof AdsPlanInput>;

/** Thrown when the organisation has not said what it sells. */
export class NoProductProfile extends Error {
  name = "NoProductProfile";
}
/** Thrown when the organisation has used its plans for the day. */
export class PlanLimitReached extends Error {
  name = "PlanLimitReached";
}

const statusPath = (id: string) => `/ads?plan=${id}`;

export const adsPlan = defineCapability<AdsPlanInput>({
  contractVersion: CONTRACT_VERSION,
  id: "ads-plan",
  title: "Search ads plan",
  summary: "Plans a Google Search campaign for one page: keywords with search volume and click price, ad groups and ad text, for a person to edit, approve and import into Google Ads. Touches no ad account and spends nothing.",
  inputSchema: AdsPlanInput,
  requiredTools: ["model", "seoData"],
  requiredScopes: [],
  entity: "ad_plans",
  statusPath,

  async results(tx) {
    const plans = await tx.query<{ id: string; campaign_name: string; page_url: string; review: string; daily_budget: string; groups: number; created_at: Date }>(
      `select p.id, p.campaign_name, p.page_url, p.review, p.daily_budget, p.created_at,
              (select count(*) from ad_groups g where g.plan_id = p.id)::int as groups
         from ad_plans p where p.status = 'completed' and p.network = 'google' order by p.created_at desc limit 20`,
    );
    return plans.map((p) => ({
      kind: "ads_plan",
      key: p.id,
      entityId: p.id,
      subject: p.page_url,
      summary: `${p.campaign_name}: ${p.groups} ad groups`,
      score: null,
      data: { review: p.review, dailyBudget: Number(p.daily_budget) },
      at: new Date(p.created_at),
    }));
  },

  async createAndStart(orgId, input) {
    const { db, adsDailyPlans } = getDeps();
    const made = await db.withOrg(orgId, async (tx) => {
      const [running] = await tx.query<{ id: string }>(`select id from ad_plans where network = 'google' and status in ('queued', 'researching', 'writing') order by created_at desc limit 1`);
      if (running) return { id: running.id, fresh: false };
      if (!(await loadSource(tx))) throw new NoProductProfile("no product profile to write from");
      if ((await plansToday(tx)) >= adsDailyPlans) throw new PlanLimitReached("daily ad plans used up");
      const host = new URL(input.pageUrl).hostname.replace(/^www\./, "");
      const [plan] = await tx.query<{ id: string }>(
        `insert into ad_plans (org_id, page_url, offer, conversion, daily_budget, match_type, campaign_name)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [orgId, input.pageUrl, input.offer, input.conversion, input.dailyBudget, input.matchType, `Markie - Search - ${host}`.slice(0, 120)],
      );
      return { id: plan.id, fresh: true };
    });
    if (!made.fresh) return { id: made.id, statusPath: statusPath(made.id) };

    try {
      const wf = await start(adsPlanWorkflow, [orgId, made.id]);
      await db.withOrg(orgId, (tx) => tx.query(`update ad_plans set workflow_run_id = $2 where id = $1`, [made.id, wf.runId]));
    } catch (err) {
      await markPlanFailed({ db, orgId, planId: made.id }, "could not start the plan");
      throw err;
    }
    return { id: made.id, statusPath: statusPath(made.id) };
  },
});
