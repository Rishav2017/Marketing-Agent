import type { GroupRow, PlanRow } from "../run";
import type { Operation } from "../../tools/google-ads";

/** Where the ads may show. `geo` is Google's criterion id for the country. */
export const COUNTRIES = {
  US: { name: "United States", geo: 2840 },
  GB: { name: "United Kingdom", geo: 2826 },
  CA: { name: "Canada", geo: 2124 },
  AU: { name: "Australia", geo: 2036 },
  IN: { name: "India", geo: 2356 },
  DE: { name: "Germany", geo: 2276 },
  FR: { name: "France", geo: 2250 },
} as const;
export type Country = keyof typeof COUNTRIES;
export const isCountry = (v: unknown): v is Country => typeof v === "string" && Object.hasOwn(COUNTRIES, v);

/** Google counts money in millionths. Whole cents only, sent as text as the API's JSON form asks. */
export const micros = (amount: number) => String(Math.round(amount * 100) * 10_000);

const MATCH = { phrase: "PHRASE", exact: "EXACT", broad: "BROAD" } as const;

/**
 * The plan as one Google Ads request: a budget, a Search campaign, its country, its negative
 * keywords, and each ad group with its keywords and its responsive search ad.
 *
 * Everything is created PAUSED. Sent in one request, Google creates all of it or none of it.
 * New things are named with negative ids so later entries can point at earlier ones.
 */
export function buildOperations(plan: PlanRow, groups: GroupRow[], opts: { customerId: string; country: Country; maxCpc: number | null }): Operation[] {
  const at = (kind: string, id: number) => `customers/${opts.customerId}/${kind}/${id}`;
  const budget = at("campaignBudgets", -1);
  const campaign = at("campaigns", -2);
  const ops: Operation[] = [
    {
      campaignBudgetOperation: {
        // Budget names must be unique in an account; the plan's id keeps this one apart.
        create: { resourceName: budget, name: `${plan.campaign_name} budget ${plan.id.slice(0, 8)}`, amountMicros: micros(Number(plan.daily_budget)), deliveryMethod: "STANDARD", explicitlyShared: false },
      },
    },
    {
      campaignOperation: {
        create: {
          resourceName: campaign,
          name: plan.campaign_name,
          status: "PAUSED",
          advertisingChannelType: "SEARCH",
          campaignBudget: budget,
          // Google Search only: no partner sites, no Display network.
          networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
          // "Maximize clicks" within the daily budget, with the person's ceiling on one click if they set one.
          targetSpend: opts.maxCpc ? { cpcBidCeilingMicros: micros(opts.maxCpc) } : {},
          // A declaration Google requires of every campaign. Markie writes ads for a product, not politics.
          containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
        },
      },
    },
    { campaignCriterionOperation: { create: { campaign, location: { geoTargetConstant: `geoTargetConstants/${COUNTRIES[opts.country].geo}` } } } },
    ...plan.negatives.map((text) => ({ campaignCriterionOperation: { create: { campaign, negative: true, keyword: { text, matchType: "BROAD" } } } })),
  ];
  groups.forEach((g, i) => {
    const adGroup = at("adGroups", -(10 + i));
    ops.push({ adGroupOperation: { create: { resourceName: adGroup, campaign, name: g.name, status: "PAUSED", type: "SEARCH_STANDARD" } } });
    for (const k of g.keywords) ops.push({ adGroupCriterionOperation: { create: { adGroup, status: "PAUSED", keyword: { text: k.keyword, matchType: MATCH[plan.match_type] } } } });
    ops.push({
      adGroupAdOperation: {
        create: {
          adGroup,
          status: "PAUSED",
          ad: { finalUrls: [plan.page_url], responsiveSearchAd: { headlines: g.headlines.slice(0, 15).map((text) => ({ text })), descriptions: g.descriptions.slice(0, 4).map((text) => ({ text })) } },
        },
      },
    });
  });
  return ops;
}
