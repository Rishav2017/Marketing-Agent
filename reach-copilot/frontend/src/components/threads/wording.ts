import type { Dimension, IntentLevel, IntentType, Thread } from "./thread-api";

export const INTENT_TYPES: Record<IntentType, string> = {
  looking_to_buy: "Looking to buy",
  asking_for_recommendations: "Asking for recommendations",
  comparing_alternatives: "Comparing alternatives",
  asking_how_to_solve_a_problem: "Asking how to solve a problem",
  complaining_about_current_solution: "Complaining about a current solution",
  discussing_competitors: "Discussing competitors",
  general_discussion: "General discussion",
  irrelevant: "Irrelevant",
};

export const INTENT_LEVELS: Record<IntentLevel, string> = {
  high: "High intent",
  medium: "Medium intent",
  low: "Low intent",
};

export const DIMENSIONS: Record<Dimension, string> = {
  buyer_intent: "Buyer intent",
  product_relevance: "Product relevance",
  problem_alignment: "Problem alignment",
  search_visibility: "Search visibility",
  audience_fit: "Audience fit",
  recency: "Recency",
};

/** A thread added by link has no title until a search finds it. */
export function threadTitle({ title, community }: Pick<Thread, "title" | "community">) {
  return title ?? (community ? `Untitled thread in r/${community}` : "Untitled thread");
}

const NEW_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** Rankings are checked weekly, so a thread counts as new until about the next check. */
export function isNewInTopTen(thread: Thread, now = Date.now()) {
  const { entered_top_ten_at: entered, google_position: position } = thread;
  return entered !== null && position !== null && now - Date.parse(entered) <= NEW_FOR_MS;
}

/** In place of the AI's sentence about a thread, which goes with the text it was drawn from. */
export const REASON_DELETED = "The AI’s explanation was deleted together with the thread’s text.";
