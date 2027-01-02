import type { Tx } from "../db/client";
import { outcomeSummary } from "../outcomes/read";

/**
 * What the brain's rules may know about this organisation's own outcomes. Worked out once per
 * pass, inside the organisation's transaction, from measurements matched to exactly one article.
 * Unattributed measurements are never read here.
 */
export type RankTrend = {
  runId: string;
  keyword: string;
  first: number;
  firstDay: string;
  latest: number;
  latestDay: string;
  /** Places gained: positive is a climb (14 → 8 is 6), negative is a slip. */
  gained: number;
};
export type OutcomeSignals = {
  /** Rank movements with enough evidence: at least two readings, MIN_TREND_DAYS or more apart. */
  trends: RankTrend[];
  /** Clicks from search per article over CLICK_WINDOW_DAYS. */
  clicks: Map<string, number>;
  /** The median of those, or null when fewer than MIN_ARTICLES_FOR_MEDIAN articles have any data. */
  medianClicks: number | null;
  /**
   * Words in more than half of this organisation's tracked keywords ("app" for an app builder).
   * They say nothing about which keywords are related, so they are ignored when keywords are compared.
   */
  commonWords: Set<string>;
};
export const NO_OUTCOMES: OutcomeSignals = { trends: [], clicks: new Map(), medianClicks: null, commonWords: new Set() };

export const TREND_WINDOW_DAYS = 90;
export const MIN_TREND_DAYS = 7;
export const CLICK_WINDOW_DAYS = 28;
export const MIN_ARTICLES_FOR_MEDIAN = 3;
/** A movement smaller than this is noise, in either direction. */
export const MOVED_PLACES = 3;
/** A word in more than this share of the tracked keywords is common to the organisation, not to a topic. */
export const COMMON_WORD_SHARE = 0.5;
/**
 * Below this many tracked keywords no word is treated as common: on a short list, the words of
 * one real topic easily make up more than half of it, and ignoring them would hide that topic.
 */
export const MIN_KEYWORDS_FOR_COMMON = 8;

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2027-01-05" as "5 Jan". */
export const shortDay = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
/** The figures behind a trend, as they are cited to a person: "14 on 5 Jan → 8 on 19 Jan". */
export const citeTrend = (t: RankTrend) => `${t.first} on ${shortDay(t.firstDay)} → ${t.latest} on ${shortDay(t.latestDay)}`;

export async function loadOutcomeSignals(tx: Tx, now: Date): Promise<OutcomeSignals> {
  const to = iso(now);
  const long = await outcomeSummary(tx, { from: iso(new Date(now.getTime() - TREND_WINDOW_DAYS * DAY)), to });
  const trends: RankTrend[] = [];
  for (const a of long.artifacts) {
    if (a.artifactType !== "article") continue;
    for (const s of a.summary) {
      if (s.metric !== "rank" || s.kind !== "point" || s.days < 2) continue;
      if (Date.parse(s.to) - Date.parse(s.from) < MIN_TREND_DAYS * DAY) continue;
      trends.push({ runId: a.artifactId, keyword: s.dimension, first: s.first, firstDay: s.from, latest: s.latest, latestDay: s.to, gained: s.first - s.latest });
    }
  }

  const recent = await outcomeSummary(tx, { from: iso(new Date(now.getTime() - CLICK_WINDOW_DAYS * DAY)), to });
  const clicks = new Map<string, number>();
  for (const a of recent.artifacts) {
    if (a.artifactType !== "article") continue;
    const s = a.summary.find((m) => m.metric === "search_clicks");
    if (s?.kind === "additive") clicks.set(a.artifactId, s.total);
  }
  const sorted = [...clicks.values()].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  const medianClicks = sorted.length < MIN_ARTICLES_FOR_MEDIAN ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const tracked = await tx.query<{ keyword: string }>(`select keyword from tracked_keywords`);
  return { trends, clicks, medianClicks, commonWords: commonWords(tracked.map((k) => k.keyword)) };
}

/**
 * Filler that never names a topic, whatever the organisation sells. Kept short on purpose: it
 * works alongside commonWords, which finds the organisation's own common words ("app") but only
 * from MIN_KEYWORDS_FOR_COMMON keywords up. Without this, a short list would relate two keywords by "best".
 */
const FILLER = new Set(["the", "and", "for", "with", "best", "how", "what", "why", "your", "you", "top", "free", "from", "that", "this", "are", "can"]);

/** The words of a keyword: lowercase, three letters or more, no filler. */
export function tokens(keyword: string): Set<string> {
  return new Set(keyword.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !FILLER.has(w)));
}

/**
 * The words that appear in more than COMMON_WORD_SHARE of the organisation's tracked keywords.
 * Worked out from the organisation's own list, so no domain word is ever hard-coded.
 */
export function commonWords(keywords: string[]): Set<string> {
  const distinct = [...new Set(keywords.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  if (distinct.length < MIN_KEYWORDS_FOR_COMMON) return new Set();
  const count = new Map<string, number>();
  for (const k of distinct) for (const w of tokens(k)) count.set(w, (count.get(w) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n > distinct.length * COMMON_WORD_SHARE).map(([w]) => w));
}

/** The words two keywords have in common, leaving out the organisation's common words. */
export function sharedTokens(a: string, b: string, common: ReadonlySet<string>): string[] {
  const other = tokens(b);
  return [...tokens(a)].filter((w) => other.has(w) && !common.has(w)).sort();
}

export const PRIORITY_SAME_KEYWORD = 20;
export const PRIORITY_SHARED_WORD = 10;

/**
 * How far up the list an article suggestion goes, from this organisation's own climbs.
 * - The suggestion's keyword is itself climbing: PRIORITY_SAME_KEYWORD.
 * - It shares a word with a climbing keyword, other than the organisation's common words: PRIORITY_SHARED_WORD.
 * Otherwise 0. The reason names the keyword, the shared word and the figures.
 */
export function priorityOf(keyword: string, signals: OutcomeSignals): { priority: number; reason: string | null } {
  const mine = keyword.trim().toLowerCase();
  if (!mine) return { priority: 0, reason: null };
  const climbers = signals.trends.filter((t) => t.gained >= MOVED_PLACES).sort((a, b) => b.gained - a.gained || a.keyword.localeCompare(b.keyword));
  const same = climbers.find((t) => t.keyword.toLowerCase() === mine);
  if (same) return { priority: PRIORITY_SAME_KEYWORD, reason: `Moved up: “${same.keyword}” is climbing for you (${citeTrend(same)}).` };
  for (const t of climbers) {
    const shared = sharedTokens(mine, t.keyword, signals.commonWords);
    if (shared.length) return { priority: PRIORITY_SHARED_WORD, reason: `Moved up: shares “${shared[0]}” with “${t.keyword}”, which is climbing for you (${citeTrend(t)}).` };
  }
  return { priority: 0, reason: null };
}
