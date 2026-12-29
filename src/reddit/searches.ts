/**
 * Turning a profile into Google searches. The patterns and limits are Reach
 * Copilot's (reach_copilot/platforms/reddit.py, discovery/searches.py).
 */

const KEYWORD_PATTERNS = ["best {} reddit"];
const COMPETITOR_PATTERNS = ["{} alternative reddit", "{} vs", "switched from {}"];

const COMMUNITY_SEARCH = "site:reddit.com/r/";
// One search joins a few keywords, so more keywords never mean more searches. Google ignores
// words after the 32nd, and the search service takes 500 characters.
const MAX_JOINED_KEYWORDS = 8;
const MAX_JOINED_WORDS = 31;
const MAX_JOINED_LENGTH = 450;

/** Most searches one scan runs. Each one is a paid request. */
export const MAX_SEARCHES = 20;

export type Search = {
  query: string;
  /** False inside one subreddit: a place in those results is no Google ranking. */
  ranks: boolean;
};

const words = (s: string) => s.split(/\s+/).filter(Boolean);

export function searchQueries(keywords: string[], competitors: string[]): string[] {
  const queries = new Map<string, string>();
  for (const [terms, patterns] of [
    [keywords, KEYWORD_PATTERNS],
    [competitors, COMPETITOR_PATTERNS],
  ] as const) {
    for (const raw of terms) {
      const term = words(raw).join(" ");
      if (!term) continue;
      for (const pattern of patterns) {
        const query = pattern.replace("{}", term);
        if (!queries.has(query.toLowerCase())) queries.set(query.toLowerCase(), query);
      }
    }
  }
  return [...queries.values()];
}

/** Such as: crm OR "sales tool". Keywords that no longer fit are left out. */
export function joinKeywords(keywords: string[]): string {
  const terms = new Map<string, string>();
  for (const keyword of keywords) {
    const parts = words(keyword.replaceAll('"', " "));
    if (!parts.length) continue;
    // In quotes nothing works as an operator, such as a minus sign or the word OR.
    const plain = parts.length === 1 && /^[\p{L}\p{N}]+$/u.test(parts[0]) && !["OR", "AND"].includes(parts[0]);
    const term = plain ? parts[0] : `"${parts.join(" ")}"`;
    const joined = [...terms.values(), term].join(" OR ");
    if (joined.length <= MAX_JOINED_LENGTH && words(joined).length <= MAX_JOINED_WORDS) {
      if (!terms.has(term.toLowerCase())) terms.set(term.toLowerCase(), term);
    }
    if (terms.size === MAX_JOINED_KEYWORDS) break;
  }
  return [...terms.values()].join(" OR ");
}

/** One search inside each subreddit, for the first keywords. */
export function communityQueries(subreddits: string[], keywords: string[]): string[] {
  const joined = joinKeywords(keywords);
  return joined ? subreddits.map((name) => `${COMMUNITY_SEARCH}${name} (${joined})`) : [];
}

const INSIDE = /site:reddit\.com\/r\/(\S+)\s*/i;

/**
 * A search as a research source wants it: the subreddit, if the search is inside one, and
 * the words without Google's extras. "best crm reddit" helps on Google; on Reddit itself
 * the word only gets in the way.
 */
export function readQuery(query: string): { subreddit: string | null; terms: string } {
  const inside = INSIDE.exec(query);
  let terms = query.replace(/\bsite:\S+\s*/gi, "").trim();
  if (inside && terms.startsWith("(") && terms.endsWith(")")) terms = terms.slice(1, -1);
  return { subreddit: inside ? inside[1].toLowerCase() : null, terms: terms.replace(/\s+reddit$/i, "") };
}

/**
 * Every search of a scan, ordinary ones first, cut to MAX_SEARCHES. Ranking and fresh
 * scans run the same ones; only where they are run differs.
 */
export function buildSearches(profile: { keywords: string[]; competitors: string[]; subreddits: string[] }): Search[] {
  return [
    ...searchQueries(profile.keywords, profile.competitors).map((query) => ({ query, ranks: true })),
    ...communityQueries(profile.subreddits, profile.keywords).map((query) => ({ query, ranks: false })),
  ].slice(0, MAX_SEARCHES);
}
