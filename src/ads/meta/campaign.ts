import type { PlanRow } from "../run";
import type { Params } from "../../tools/meta-ads";
import type { MetaAdRow } from "./run";

/**
 * Meta takes budgets in the account currency's smallest unit: "such as cents for USD", so $20 a day
 * is 2000 (Marketing API, Bidding > Budgets). Currencies its Currencies page lists with an offset
 * of 1 have no smaller unit. Only the ones that page names are listed here.
 */
const WHOLE_UNIT_CURRENCIES = new Set(["JPY", "KRW", "CLP", "VND"]);
export const minorUnits = (amount: number, currency: string) => Math.round(amount * (WHOLE_UNIT_CURRENCIES.has(currency.toUpperCase()) ? 1 : 100));

/** The campaign: Traffic, bought at auction, paused. Budgets are set on the ad set. */
export const campaignParams = (plan: PlanRow): Params => ({
  name: plan.campaign_name,
  objective: "OUTCOME_TRAFFIC",
  status: "PAUSED",
  // A declaration Meta requires of every campaign: none of housing, employment, financial products or politics.
  special_ad_categories: [],
  is_adset_budget_sharing_enabled: false,
});

/** The ad set: who sees the ad, where, and what a day may cost. Paused. */
export const adSetParams = (plan: PlanRow, campaignId: string, currency: string): Params => ({
  name: `${plan.campaign_name} - ${plan.country}`,
  campaign_id: campaignId,
  daily_budget: minorUnits(Number(plan.daily_budget), currency),
  billing_event: "IMPRESSIONS",
  optimization_goal: "LINK_CLICKS",
  // Named, because without it Meta's default is a strategy that needs a bid cap.
  bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  targeting: {
    geo_locations: { countries: [plan.country] },
    // Facebook Feed only for now.
    publisher_platforms: ["facebook"],
    facebook_positions: ["feed"],
    // Meta's automatic audience within the country. New ad sets must say 1 or 0.
    targeting_automation: { advantage_audience: 1 },
  },
  status: "PAUSED",
});

/** The creative: a link post for the Page with the image, the text and the button. */
export const creativeParams = (plan: PlanRow, ad: MetaAdRow, pageId: string, imageHash: string): Params => ({
  name: `${plan.campaign_name} - ${ad.position}`.slice(0, 100),
  object_story_spec: {
    page_id: pageId,
    link_data: {
      link: plan.page_url,
      message: ad.primary_text,
      name: ad.headline,
      ...(ad.description ? { description: ad.description } : {}),
      image_hash: imageHash,
      call_to_action: { type: plan.cta ?? "LEARN_MORE", value: { link: plan.page_url } },
    },
  },
});

/** The ad: one creative in the ad set. Paused. */
export const adParams = (plan: PlanRow, ad: MetaAdRow, adSetId: string, creativeId: string): Params => ({
  name: `${plan.campaign_name} - variation ${ad.position}`,
  adset_id: adSetId,
  creative: { creative_id: creativeId },
  status: "PAUSED",
});
