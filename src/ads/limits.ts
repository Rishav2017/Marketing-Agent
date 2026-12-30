/**
 * Google's limits for a responsive search ad, from Google Ads Help
 * ("About responsive search ads"): at least 3 and up to 15 headlines of 30 characters,
 * at least 2 and up to 4 descriptions of 90 characters.
 */
export const HEADLINE_MAX = 30;
export const DESCRIPTION_MAX = 90;
export const HEADLINES = { min: 3, max: 15 };
export const DESCRIPTIONS = { min: 2, max: 4 };

/** Length as Google counts it: a character of a double-width script (Chinese, Japanese, Korean) counts as 2. */
export function adLength(text: string): number {
  let n = 0;
  for (const ch of text) n += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u.test(ch) ? 2 : 1;
  return n;
}

export const MATCH_TYPES = ["phrase", "exact", "broad"] as const;
export type MatchType = (typeof MATCH_TYPES)[number];
export const MATCH_LABELS: Record<MatchType, string> = { phrase: "Phrase", exact: "Exact", broad: "Broad" };
export const isMatchType = (v: unknown): v is MatchType => (MATCH_TYPES as readonly unknown[]).includes(v);

/**
 * A search term from the keyword data, made safe to store, show and put in a file:
 * letters, digits, spaces and a few marks only. Null when nothing usable is left.
 * This also removes what a spreadsheet would read as a formula (= + - @ at the start).
 */
export function cleanKeyword(raw: string): string | null {
  const text = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N} '&.-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-.'& ]+/, "");
  if (!text || text.length > 80 || text.split(" ").length > 10) return null;
  return text;
}

/** One line of ad text, as a person or the model wrote it: single spaces, no line breaks. */
export const cleanLine = (raw: string) => raw.replace(/\s+/g, " ").trim();
