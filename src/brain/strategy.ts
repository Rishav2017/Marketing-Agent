import { CHANNEL_LABELS, GOALS, type Channel, type Goal, type Strategy } from "../strategy/strategy";
import { PRIORITY_SAME_KEYWORD } from "./outcomes";

/**
 * How the strategy orders the brain's suggestions. Three separate things, never one number:
 *
 * 1. SUPPRESSION: a channel with a share of 0 proposes nothing, and its open suggestions are withdrawn.
 * 2. TIER: a rule that serves the strategy's goal is tier 1, any other is tier 0. Tier 1 is listed
 *    first, whatever the priorities are.
 * 3. PRIORITY within a tier: the outcome boost (what is working for this organisation) plus a
 *    small strategy boost from the channel's share.
 *
 * The strategy boost is at most STRATEGY_BOOST_MAX, which is below the smallest outcome boost:
 * a number typed into a plan never outranks evidence of what is working.
 *
 * Precedence, on purpose: the goal tier comes before outcome evidence. An off-goal suggestion
 * with a strong outcome boost is listed below an on-goal one with none. It is not suppressed,
 * only lower: the goal says what the organisation wants, evidence orders the work inside that.
 *
 * Suggestions a person asked for in the chat (rule "chat") never pass through here: an explicit
 * request is not suppressed or reordered by a standing plan, even for a channel at 0%.
 */

/**
 * The channel of the work a capability does. A rule belongs to the channel of the capability it
 * PROPOSES, not of the result that triggered it: "a published article suggests a Reddit scan" is
 * Reddit work and obeys Reddit's share.
 */
export const CHANNEL_OF_CAPABILITY: Record<string, Channel> = {
  "seo-article": "seo",
  "seo-audit": "seo",
  "seo-domain": "seo",
  "seo-positions": "seo",
  "reddit-threads": "reddit",
  "linkedin-posts": "linkedin",
  "facebook-posts": "facebook",
  "x-posts": "x",
  "ads-plan": "ads",
  "meta-ads-plan": "ads",
};

/**
 * Which rules serve which goal. A rule not listed for the goal still proposes, in the lower tier.
 * "signups" is a judgment that cannot be checked against outcomes yet: nothing records conversions.
 */
export const GOAL_RULES: Record<Goal, readonly string[]> = {
  search_traffic: ["thin-page-article", "reddit-question-article", "striking-distance-article", "climber-supporting-article", "stale-audit", "stale-positions"],
  signups: ["thin-page-article", "striking-distance-article", "climber-supporting-article", "article-reddit-scan", "clicks-linkedin-post", "clicks-x-post"],
  awareness: ["article-reddit-scan", "reddit-question-article", "article-linkedin-post", "clicks-linkedin-post", "clicks-x-post"],
  community: ["article-reddit-scan", "reddit-question-article"],
  thought_leadership: ["article-linkedin-post", "clicks-linkedin-post", "clicks-x-post"],
};

/** Share of the plan -> boost. Buckets, so a point or two of share changes nothing. */
export const STRATEGY_BUCKETS = [
  { from: 40, boost: 8 },
  { from: 20, boost: 4 },
] as const;
export const STRATEGY_BOOST_MAX = 8;
/** The largest priority any suggestion can have. The column allows up to 100. */
export const PRIORITY_MAX = PRIORITY_SAME_KEYWORD + STRATEGY_BOOST_MAX;

export const strategyBoost = (share: number) => STRATEGY_BUCKETS.find((b) => share >= b.from)?.boost ?? 0;

export type Placement =
  /** The channel has no share: propose nothing and withdraw what is open. */
  | { suppressed: true }
  | { suppressed: false; tier: 0 | 1; priority: number; reason: string | null; strategyVersion: number | null };

/**
 * Where a rule's suggestion goes, given the strategy and the outcome boost already worked out for it.
 * With no strategy, it is exactly the outcome ordering: tier 0, the outcome priority and reason.
 */
export function place(rule: { id: string; capability: string }, strategy: Strategy | null, outcome: { priority: number; reason: string | null }): Placement {
  const channel = CHANNEL_OF_CAPABILITY[rule.capability];
  // A capability with no channel is not steered by the strategy at all.
  if (!strategy || !channel) return { suppressed: false, tier: 0, priority: outcome.priority, reason: outcome.reason, strategyVersion: null };
  const share = strategy.split[channel];
  if (share === 0) return { suppressed: true };
  const onGoal = GOAL_RULES[strategy.goal].includes(rule.id);
  const boost = strategyBoost(share);
  const parts = [
    outcome.reason ? `${outcome.reason.replace(/\.$/, "")} (+${outcome.priority}).` : null,
    boost > 0 ? `Strategy v${strategy.version}: ${CHANNEL_LABELS[channel]} has ${share}% of the plan (+${boost}).` : null,
    onGoal ? `Listed first because it serves the goal “${GOALS[strategy.goal]}” (strategy v${strategy.version}).` : null,
  ].filter(Boolean);
  return {
    suppressed: false,
    tier: onGoal ? 1 : 0,
    priority: Math.min(100, outcome.priority + boost),
    reason: parts.length ? parts.join(" ").slice(0, 400) : null,
    strategyVersion: strategy.version,
  };
}
