import { z } from "zod";

/**
 * What the model is asked to judge about a thread, and how code turns its
 * answer into a score. The rules, weights and rounding are Reach Copilot's
 * (reach_copilot/scoring/assessment.py and rules.py), so the two give the
 * same number for the same answer.
 */

// Raise this whenever a change here could change a stored result.
export const SCORING_RULES_VERSION = 1;

// Below this the thread is not about anything the product does.
export const MIN_PRODUCT_RELEVANCE = 10;

export const INTENT_LEVELS = {
  looking_to_buy: "high",
  asking_for_recommendations: "high",
  comparing_alternatives: "high",
  asking_how_to_solve_a_problem: "medium",
  complaining_about_current_solution: "medium",
  discussing_competitors: "medium",
  general_discussion: "low",
  irrelevant: "low",
} as const;
export type IntentType = keyof typeof INTENT_LEVELS;
export type IntentLevel = (typeof INTENT_LEVELS)[IntentType];

const rating = z.number().int().min(0).max(100);

/** The model's answer. Untrusted: anything not exactly in this shape is refused. */
export const ThreadAssessment = z.strictObject({
  intent_type: z.enum(Object.keys(INTENT_LEVELS) as [IntentType, ...IntentType[]]),
  buyer_intent: rating,
  product_relevance: rating,
  problem_alignment: rating,
  audience_fit: rating,
  reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((s) => !/[\p{Cc}\u2028\u2029]/u.test(s), "The reason must be one line without control characters")
    .describe("One sentence explaining the ratings."),
});
export type ThreadAssessment = z.infer<typeof ThreadAssessment>;

export const DIMENSIONS = [
  "buyer_intent",
  "product_relevance",
  "problem_alignment",
  "search_visibility",
  "audience_fit",
  "recency",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Whole numbers that need not add up to 100. */
export const DEFAULT_WEIGHTS: Record<Dimension, number> = {
  buyer_intent: 30,
  product_relevance: 25,
  problem_alignment: 20,
  search_visibility: 10,
  audience_fit: 10,
  recency: 5,
};

export type DimensionScore = {
  dimension: Dimension;
  /** An unknown rating is null and contributes nothing. */
  rating: number | null;
  weight: number;
  contribution: number;
};

export type OpportunityScore = {
  /** The contributions in the breakdown always add up to this. */
  total: number;
  isOpportunity: boolean;
  intentType: IntentType;
  intentLevel: IntentLevel;
  reason: string;
  breakdown: DimensionScore[];
  rulesVersion: number;
};

/** 100 for first place, 10 less for each place after it, 0 beyond the first page. */
export function rateSearchVisibility(googlePosition: number | null): number | null {
  if (googlePosition === null) return null;
  if (googlePosition < 1) throw new Error("Google positions start at 1");
  return Math.max(0, 110 - 10 * googlePosition);
}

const DAY = 86_400_000;
// Oldest age for each rating. Broad steps, because dates in search results are approximate.
const RECENCY_STEPS: [number, number][] = [
  [1 * DAY, 100],
  [7 * DAY, 75],
  [30 * DAY, 50],
  [365 * DAY, 25],
];

/** Newer threads rate higher. Null if the date is missing or impossibly far ahead. */
export function rateRecency(postedAt: Date | null, now: Date): number | null {
  if (postedAt === null || postedAt.getTime() - now.getTime() > DAY) return null;
  const age = now.getTime() - postedAt.getTime();
  return RECENCY_STEPS.find(([oldest]) => age <= oldest)?.[1] ?? 0;
}

/**
 * Score one thread. `googlePosition` must come from an ordinary search: a place
 * in results limited to one subreddit says nothing about ranking, so pass null.
 */
export function scoreThread(
  assessment: ThreadAssessment,
  opts: { googlePosition: number | null; postedAt: Date | null; now: Date; weights?: Record<Dimension, number> },
): OpportunityScore {
  const weights = opts.weights ?? DEFAULT_WEIGHTS;
  const ratings: Record<Dimension, number | null> = {
    buyer_intent: assessment.buyer_intent,
    product_relevance: assessment.product_relevance,
    problem_alignment: assessment.problem_alignment,
    search_visibility: rateSearchVisibility(opts.googlePosition),
    audience_fit: assessment.audience_fit,
    recency: rateRecency(opts.postedAt, opts.now),
  };
  const isOpportunity =
    assessment.intent_type !== "irrelevant" && assessment.product_relevance >= MIN_PRODUCT_RELEVANCE;
  const shares = isOpportunity ? contributions(ratings, weights) : new Map<Dimension, number>();
  return {
    total: [...shares.values()].reduce((a, b) => a + b, 0),
    isOpportunity,
    intentType: assessment.intent_type,
    intentLevel: INTENT_LEVELS[assessment.intent_type],
    reason: assessment.reason,
    breakdown: DIMENSIONS.map((dimension) => ({
      dimension,
      rating: ratings[dimension],
      weight: weights[dimension],
      contribution: shares.get(dimension) ?? 0,
    })),
    rulesVersion: SCORING_RULES_VERSION,
  };
}

/**
 * Whole points per known dimension, adding up to the correctly rounded total.
 * Whole-number arithmetic throughout, so no floating point error can creep in.
 */
function contributions(ratings: Record<Dimension, number | null>, weights: Record<Dimension, number>) {
  const points = new Map<Dimension, number>();
  for (const dimension of DIMENSIONS) {
    const r = ratings[dimension];
    if (r !== null) points.set(dimension, r * weights[dimension]);
  }
  const knownWeight = [...points.keys()].reduce((sum, d) => sum + weights[d], 0);
  const shares = new Map<Dimension, number>();
  if (knownWeight === 0) return shares; // Everything that counts is unknown, so nothing is earned.

  const sum = [...points.values()].reduce((a, b) => a + b, 0);
  const total = Math.floor((2 * sum + knownWeight) / (2 * knownWeight)); // half rounds up
  for (const [dimension, value] of points) shares.set(dimension, Math.floor(value / knownWeight));
  // Points lost by rounding down go to the dimensions that lost the most.
  const byLoss = [...points.keys()].sort((a, b) => (points.get(b)! % knownWeight) - (points.get(a)! % knownWeight));
  const missing = total - [...shares.values()].reduce((a, b) => a + b, 0);
  for (const dimension of byLoss.slice(0, missing)) shares.set(dimension, shares.get(dimension)! + 1);
  return shares;
}
