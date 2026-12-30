import type { Policy, Topic } from "./policy-api";

export const TOPIC_LABELS: Record<Topic, string> = {
  outcome: "Product mentions",
  mention_conditions: "Conditions for a mention",
  self_promotion_limits: "Self-promotion limits",
  promotional_thread: "Promotional thread",
  ai_content: "AI-written content",
  disclosure: "Disclosure",
  disclosure_details: "How to disclose",
  links: "Links",
  link_conditions: "Conditions for links",
  min_account_age_days: "Minimum account age, in days",
  min_karma: "Minimum karma",
  strictness: "Strictness",
};

export type ChoiceTopic = "outcome" | "ai_content" | "disclosure" | "links" | "strictness";
export type StatementsTopic =
  | "mention_conditions"
  | "self_promotion_limits"
  | "disclosure_details"
  | "link_conditions";
export type MinimumTopic = "min_account_age_days" | "min_karma";

type Tone = "neutral" | "success" | "warning" | "danger";
type Words<Value extends string> = Record<Value, { label: string; tone: Tone }>;

const permission: Words<"allowed" | "banned" | "unclear"> = {
  allowed: { label: "Allowed", tone: "success" },
  banned: { label: "Banned", tone: "danger" },
  unclear: { label: "Unclear: treated as not allowed", tone: "warning" },
};

/** "Unclear" always says what it means in practice, so nobody reads it as permission. */
export const CHOICES: { [T in ChoiceTopic]: Words<Policy[T]["value"]> } = {
  outcome: {
    skip: { label: "Skip this subreddit", tone: "danger" },
    help_only: { label: "Help only, no mention", tone: "neutral" },
    promotional_thread_required: { label: "Promotional thread only", tone: "warning" },
    mention_allowed: { label: "Mention allowed, with conditions", tone: "success" },
  },
  ai_content: permission,
  links: permission,
  disclosure: {
    required: { label: "Required", tone: "neutral" },
    not_stated: { label: "The rules do not say", tone: "neutral" },
    forbidden: { label: "Forbidden, so no mentions", tone: "danger" },
    unclear: { label: "Unclear: treated as required", tone: "warning" },
  },
  strictness: {
    low: { label: "Low", tone: "neutral" },
    moderate: { label: "Moderate", tone: "neutral" },
    high: { label: "High", tone: "neutral" },
    very_high: { label: "Very high", tone: "neutral" },
  },
};

export const MINIMUMS = {
  not_stated: { label: "The rules state none", tone: "neutral" },
  stated: { label: "The rules state one", tone: "neutral" },
  unclear: { label: "Unclear: no account passes", tone: "warning" },
} as const;

export function choice(topic: ChoiceTopic, value: string) {
  return (CHOICES[topic] as Words<string>)[value]!;
}

export const WHO_CONFIRMS = "Only an Owner or an Admin can confirm a policy.";
export const WHO_PASTES = "Only an Owner or a Researcher can paste rules.";
