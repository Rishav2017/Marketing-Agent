/**
 * Text rules for grounding: how quotes and numbers are compared, and which
 * wording must be backed by a Fact. Pure functions, no model.
 */

/**
 * Canonical form for comparing text: case, whitespace, quote and dash styles,
 * and number / price / percent formats are evened out, so "1,000" equals
 * "1000", "10 percent" equals "10%" and "5 dollars" equals "$5".
 */
export function normalize(s: string): string {
  let t = s.normalize("NFKC").toLowerCase();
  t = t.replace(/[\u2018\u2019\u201a\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u2033]/g, '"');
  t = t.replace(/[\u2010-\u2015\u2212]/g, "-");
  t = t.replace(/(\d),(?=\d{3}(?!\d))/g, "$1"); // 1,000,000 -> 1000000
  t = t.replace(/(\d+(?:\.\d+)?)\s*(?:percent|per cent|pct)\b/g, "$1%");
  t = t.replace(/(\d)\s+%/g, "$1%");
  t = t.replace(/(?:us\$|usd)\s*(\d+(?:\.\d+)?)/g, "$$$1");
  t = t.replace(/(\d+(?:\.\d+)?)\s*(?:us dollars?|dollars?|usd|bucks)\b/g, "$$$1");
  t = t.replace(/\$\s+(\d)/g, "$$$1");
  t = t.replace(/(\d)\.0+(?!\d)/g, "$1"); // 5.00 -> 5
  return t.replace(/\s+/g, " ").trim();
}

/** A quote must be this long (after normalising) to count as evidence. */
export const MIN_QUOTE_LENGTH = 15;

/** True when `quote` appears in `source`, ignoring formatting differences. */
export function containsQuote(source: string, quote: string): boolean {
  const q = normalize(quote);
  return q.length >= MIN_QUOTE_LENGTH && normalize(source).includes(q);
}

// A number that stands on its own: not part of a name such as "Base44" or "GPT-4".
const NUMBER = /(?<![a-z0-9.])(?<![a-z]-)\$?\d+(?:\.\d+)?(?:[kmb](?![a-z0-9]))?%?(?![a-z0-9])/g;

/** Numbers, prices and percentages in a text, in canonical form. */
export function numbersIn(text: string): string[] {
  return normalize(text).match(NUMBER) ?? [];
}

// "Step 2", "Option 3", "1." at the start of a line: numbering, not a claim.
const ENUMERATOR =
  /\b(?:steps?|options?|tips?|parts?|phases?|stages?|chapters?|sections?|examples?|figures?|tables?|rules?|lessons?|methods?|questions?|items?|points?|reasons?|ways?|types?|levels?|tiers?|no\.|#)\s*\d+\b|^\d+[.)](?=\s)/g;

const SUPERLATIVES: RegExp[] = [
  /\b(?:best|worst|fastest|slowest|cheapest|easiest|simplest|largest|biggest|smallest|highest|lowest|strongest|safest|newest|greatest|finest|quickest)\b/,
  /\b(?:leading|top-rated|top rated|number one|no\. ?1|#1|unrivall?ed|unmatched|unbeatable|world-class|best-in-class|industry-leading|market-leading|superior|outperforms?|second to none)\b/,
  /\bthe (?:most|least)\b/,
  /\bmore than any\b/,
];
// "faster than X", "more templates than Y": a comparison inside one clause.
// "rather than" and "other than" are not comparisons.
const COMPARISON =
  /\b(?:more|less|fewer|better|worse|faster|slower|cheaper|easier|bigger|larger|smaller|higher|lower|stronger|safer)\b[^.!?,;:()]{0,40}?\b(?<!rather )(?<!other )than\b/;

export type Trigger = { kind: "number" | "superlative"; match: string };

/**
 * Wording that must rest on a Fact: numbers, prices, percentages, dates,
 * superlatives and comparisons. `exempt` phrases (the target keyword and the
 * keywords the brief asks for) are ignored wherever they appear, so a keyword
 * such as "best app builder" does not trip the rule by itself.
 */
export function mustCite(text: string, exempt: string | string[] = []): Trigger[] {
  const t = without(text, [exempt].flat()).replace(ENUMERATOR, " ");

  const out: Trigger[] = [];
  for (const n of t.match(NUMBER) ?? []) out.push({ kind: "number", match: n });
  for (const re of SUPERLATIVES) {
    const m = re.exec(t);
    if (m) out.push({ kind: "superlative", match: m[0] });
  }
  const cmp = COMPARISON.exec(t);
  if (cmp) out.push({ kind: "superlative", match: cmp[0] });
  return out;
}

/** `text` with every occurrence of each of `parts` removed (compared in canonical form). */
export function without(text: string, parts: string[]): string {
  let t = normalize(text);
  for (const p of [...parts].sort((a, b) => b.length - a.length)) {
    const n = normalize(p);
    if (n) t = t.split(n).join(" ");
  }
  return t;
}
