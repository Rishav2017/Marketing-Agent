import { start } from "workflow/api";
import { z } from "zod";
import { CTAS, META_COUNTRIES, type Cta, type MetaCountry } from "@/src/ads/meta/limits";
import { markPlanFailed, plansToday } from "@/src/ads/run";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { loadSource } from "@/src/social/run";
import { metaAdsPlanWorkflow } from "@/workflows/meta-ads-plan";
import { NoProductProfile, pageUrl, PlanLimitReached } from "./ads-plan";

export const MetaAdsPlanInput = z.object({
  pageUrl,
  // What that page offers, in the person's words. The agent writes from this and the product profile.
  offer: z.string().trim().min(10).max(600),
  conversion: z.string().trim().min(3).max(200),
  dailyBudget: z.coerce.number().min(1).max(10000),
  country: z.enum(Object.keys(META_COUNTRIES) as [MetaCountry, ...MetaCountry[]]).default("US"),
  cta: z.enum(Object.keys(CTAS) as [Cta, ...Cta[]]).default("LEARN_MORE"),
});
export type MetaAdsPlanInput = z.infer<typeof MetaAdsPlanInput>;

const statusPath = (id: string) => `/ads/meta?plan=${id}`;

export const metaAdsPlan = defineCapability<MetaAdsPlanInput>({
  contractVersion: CONTRACT_VERSION,
  id: "meta-ads-plan",
  title: "Meta ads plan",
  summary: "Writes a Facebook and Instagram image ad for one page in a few variations of the text, for a person to edit, add an image to and approve. Touches no ad account and spends nothing.",
  inputSchema: MetaAdsPlanInput,
  requiredTools: ["model"],
  requiredScopes: [],
  entity: "ad_plans",
  statusPath,

  async results(tx) {
    const plans = await tx.query<{ id: string; campaign_name: string; page_url: string; review: string; daily_budget: string; ads: number; created_at: Date }>(
      `select p.id, p.campaign_name, p.page_url, p.review, p.daily_budget, p.created_at,
              (select count(*) from meta_ads a where a.plan_id = p.id)::int as ads
         from ad_plans p where p.status = 'completed' and p.network = 'meta' order by p.created_at desc limit 20`,
    );
    return plans.map((p) => ({
      kind: "meta_ads_plan",
      key: p.id,
      entityId: p.id,
      subject: p.page_url,
      summary: `${p.campaign_name}: ${p.ads} ad ${p.ads === 1 ? "variation" : "variations"}`,
      score: null,
      data: { review: p.review, dailyBudget: Number(p.daily_budget) },
      at: new Date(p.created_at),
    }));
  },

  async createAndStart(orgId, input) {
    const { db, adsDailyPlans } = getDeps();
    const made = await db.withOrg(orgId, async (tx) => {
      const [running] = await tx.query<{ id: string }>(`select id from ad_plans where network = 'meta' and status in ('queued', 'researching', 'writing') order by created_at desc limit 1`);
      if (running) return { id: running.id, fresh: false };
      if (!(await loadSource(tx))) throw new NoProductProfile("no product profile to write from");
      // One daily allowance for ad plans of both kinds.
      if ((await plansToday(tx)) >= adsDailyPlans) throw new PlanLimitReached("daily ad plans used up");
      const host = new URL(input.pageUrl).hostname.replace(/^www\./, "");
      const [plan] = await tx.query<{ id: string }>(
        `insert into ad_plans (org_id, network, page_url, offer, conversion, daily_budget, country, cta, campaign_name)
         values ($1, 'meta', $2, $3, $4, $5, $6, $7, $8) returning id`,
        [orgId, input.pageUrl, input.offer, input.conversion, input.dailyBudget, input.country, input.cta, `Markie - Meta - ${host}`.slice(0, 120)],
      );
      return { id: plan.id, fresh: true };
    });
    if (!made.fresh) return { id: made.id, statusPath: statusPath(made.id) };

    try {
      const wf = await start(metaAdsPlanWorkflow, [orgId, made.id]);
      await db.withOrg(orgId, (tx) => tx.query(`update ad_plans set workflow_run_id = $2 where id = $1`, [made.id, wf.runId]));
    } catch (err) {
      await markPlanFailed({ db, orgId, planId: made.id }, "could not start the plan");
      throw err;
    }
    return { id: made.id, statusPath: statusPath(made.id) };
  },
});
