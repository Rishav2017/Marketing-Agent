import { canRetry } from "../handoffs/audit-to-article";
import { readQuery } from "../reddit/searches";
import type { BoardResult } from "./board";
import type { Strategy } from "../strategy/strategy";
import { citeTrend, CLICK_WINDOW_DAYS, MOVED_PLACES, NO_OUTCOMES, sharedTokens, type OutcomeSignals } from "./outcomes";

/**
 * The rules table: which kind of result can become which agent's input, and the
 * function that converts one to the other. Adding an agent means adding rows here;
 * no agent's code changes, and no agent ever calls another.
 *
 * A rule is a pure function of the board. It uses the structured fields of a result.
 * Where a field holds text from the web (a page title, a thread title) it may only
 * be offered as an editable suggestion, marked `fromWeb`, for a person to confirm.
 */
export type Editable = { name: string; label: string; fromWeb?: boolean };

export type Draft = {
  /** Identity within the rule: the same evidence always gives the same key. */
  key: string;
  title: string;
  reason: string;
  /** The capability's input. Checked against its schema again when approved. */
  input: Record<string, unknown>;
  editable: Editable[];
  evidence: BoardResult[];
};

/**
 * `outcomes` is this organisation's own outcome history, worked out once per pass by runBrain.
 * A rule may use it to decide and must cite its figures in the proposal's reason. The proposal's
 * `evidence` stays board results (the article), because depth, and so the limit on chains, comes from them.
 */
export type RuleContext = {
  now: Date;
  freshScans: boolean;
  outcomes?: OutcomeSignals;
  /** The organisation's current strategy; null when it has none. Left out, runBrain loads it. It orders and suppresses; rules do not read it. */
  strategy?: Strategy | null;
};

export type Rule = {
  id: string;
  /** What kind of result it reads, and which capability it proposes to start. */
  reads: string;
  capability: string;
  propose: (board: BoardResult[], ctx: RuleContext) => Draft[];
};

const text = (v: unknown) => (typeof v === "string" ? v : "");
const of = (board: BoardResult[], kind: string) => board.filter((r) => r.kind === kind);
const DAY = 86_400_000;
export const STRONG_THREAD = 60;
export const STALE_AUDIT_DAYS = 30;
export const STALE_POSITIONS_DAYS = 7;
/** Only a recently published article suggests a LinkedIn post, and only a couple at a time. */
export const LINKEDIN_ARTICLE_DAYS = 14;
export const LINKEDIN_ARTICLES_AT_ONCE = 2;
/** Page one, below the top three: where a supporting article is worth writing for a climber. */
export const PAGE_ONE = { from: 4, to: 10 };
/** "No recent post": none on the same topic on that network in this many days. */
export const RECENT_POST_DAYS = 28;
export const CLICK_POSTS_AT_ONCE = 2;
/** Page two of Google: close enough that one good article can move it onto page one. */
export const STRIKING = { from: 11, to: 20 };

/** An article that exists, or is on its way, counts. One that ended without an article does not. */
const liveArticles = (board: BoardResult[]) => of(board, "article").filter((a) => !canRetry(text(a.data.status)));

/**
 * The keyword behind a search the org's profile produced: "best ai app builder reddit" and
 * `site:reddit.com/r/nocode (ai app builder OR "ai app builder")` both give "ai app builder".
 */
export function keywordOf(query: string): string {
  return readQuery(query)
    .terms.split(/\s+OR\s+/)[0]
    .replace(/["()]/g, "")
    .replace(/^best\s+/i, "")
    .trim()
    .toLowerCase()
    .slice(0, 100);
}

/** Google adds the community to a thread's title: "Best AI tool : r/reactnative". */
const threadTopic = (title: string) => title.replace(/\s*[:|-]\s*r\/\w+\s*$/i, "").trim().slice(0, 200);

/**
 * Pages that are short on purpose: contact, sign-in, legal, bug report and the like.
 * Thin content there is not a gap an article would fill.
 */
const UTILITY_SEGMENT =
  /^(contact(-?us)?|log-?in|log-?out|sign-?(in|up|out)|register|account|password|reset(-password)?|privacy(-policy)?|terms(-of-(service|use)|-and-conditions|-conditions)?|tos|legal|cookies?(-policy)?|refunds?(-policy)?|report-?a?-?bug|bug-?report|feedback|cart|checkout|search|unsubscribe|thank-?you|thanks|404|sitemap)$/i;
const UTILITY_TITLE =
  /^(contact( us)?|log ?in|sign ?(in|up)|register|privacy( policy)?|terms( of (service|use)| (and|&) conditions)?|legal|cookie policy|refund policy|report a bug|feedback|page not found|404)(\s*[|:·–—-].*)?$/i;

export function isUtilityPage(url: string, title: string): boolean {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // Not a full address: treat it as a path.
  }
  const segments = path.split("/").filter(Boolean);
  const last = (segments.at(-1) ?? "").replace(/\.[a-z0-9]+$/i, "");
  return UTILITY_SEGMENT.test(last) || UTILITY_TITLE.test(title.trim());
}

/**
 * Articles whose clicks from search are above this organisation's own median, most clicks first,
 * with no post about them on the network in RECENT_POST_DAYS.
 */
function clickWinners(board: BoardResult[], ctx: RuleContext, postKind: string, olderThanDays: number) {
  const { clicks, medianClicks } = ctx.outcomes ?? NO_OUTCOMES;
  if (medianClicks === null) return [];
  const recent = new Set(
    of(board, postKind)
      .filter((p) => ctx.now.getTime() - p.at.getTime() <= RECENT_POST_DAYS * DAY)
      .map((p) => text(p.data.topic).toLowerCase()),
  );
  return of(board, "article")
    .filter((a) => a.data.status === "published" && ctx.now.getTime() - a.at.getTime() > olderThanDays * DAY)
    .map((a) => ({ a, clicks: clicks.get(text(a.data.runId)) ?? 0, topic: a.summary.slice(0, 200) }))
    .filter((w) => w.clicks > medianClicks && !recent.has(w.topic.toLowerCase()))
    .sort((x, y) => y.clicks - x.clicks || x.a.key.localeCompare(y.a.key))
    .slice(0, CLICK_POSTS_AT_ONCE)
    .map((w) => ({ ...w, median: medianClicks }));
}
const clicksReason = (w: { topic: string; clicks: number; median: number }, network: string) =>
  `“${w.topic}” had ${w.clicks} clicks from search in the last ${CLICK_WINDOW_DAYS} days; the median for your articles is ${w.median}. There has been no ${network} post about it in the last ${RECENT_POST_DAYS} days. You post it yourself.`;

const ARTICLE_FIELDS: Editable[] = [
  { name: "topic", label: "Topic" },
  { name: "keyword", label: "Target keyword" },
];

export const RULES: readonly Rule[] = [
  {
    // The first handoff ever built (src/handoffs/audit-to-article.ts), now one row among several.
    id: "thin-page-article",
    reads: "audit_finding",
    capability: "seo-article",
    propose(board) {
      const covered = new Set(liveArticles(board).map((a) => `${text(a.data.sourceIssue)}:${text(a.data.sourceUrl)}`));
      return of(board, "audit_finding")
        .filter((f) => f.data.issueCode === "thin-content" && !covered.has(f.key))
        .filter((f) => !isUtilityPage(text(f.data.url), text(f.data.topic)))
        .map((f) => ({
          key: f.key,
          title: "Write an article for a thin page",
          reason: `${f.subject} has too little content to rank. A new article on its topic gives the site something to rank with. The page itself is not changed.`,
          input: {
            topic: text(f.data.topic),
            keyword: text(f.data.keyword),
            competitors: [],
            source: { kind: "audit_finding", auditId: f.data.auditId, issueCode: f.data.issueCode, url: f.data.url },
          },
          // Suggested from the page's own title, which is third-party text.
          editable: ARTICLE_FIELDS.map((field) => ({ ...field, fromWeb: true })),
          evidence: [f],
        }));
    },
  },
  {
    id: "reddit-question-article",
    reads: "reddit_opportunity",
    capability: "seo-article",
    propose(board) {
      const written = new Set(liveArticles(board).map((a) => text(a.data.keyword).toLowerCase()));
      // Strong threads, best first, grouped by the keyword whose search found them: one article per question.
      const groups = new Map<string, { keyword: string; threads: BoardResult[] }>();
      for (const t of of(board, "reddit_opportunity")
        .filter((t) => (t.score ?? 0) >= STRONG_THREAD)
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.key.localeCompare(b.key))) {
        // The keyword is from the search, which the org typed. The topic is the thread's title, which is Reddit's.
        const keyword = keywordOf(text(t.data.query));
        if (keyword && written.has(keyword)) continue;
        const id = keyword || `thread:${t.key}`;
        const group = groups.get(id) ?? { keyword, threads: [] };
        group.threads.push(t);
        groups.set(id, group);
      }
      return [...groups.entries()].map(([id, { keyword, threads }]) => {
        const [best] = threads;
        return {
          key: id,
          title: "Write an article that answers a Reddit question",
          reason:
            threads.length > 1
              ? `${threads.length} threads about “${keyword}” scored ${STRONG_THREAD} or more as opportunities, the best ${best.score}. An article that answers them gives you something useful to point to in each.`
              : `A thread in ${best.subject} scored ${best.score} as an opportunity. An article that answers it gives you something useful to point to, there and in similar threads.`,
          input: { topic: threadTopic(best.summary), keyword, competitors: [] },
          editable: [
            { name: "topic", label: "Topic", fromWeb: true },
            { name: "keyword", label: "Target keyword" },
          ],
          evidence: threads.slice(0, 3),
        };
      });
    },
  },
  {
    id: "article-reddit-scan",
    reads: "article",
    capability: "reddit-threads",
    propose(board, ctx) {
      // One scan per keyword, however many articles share it. The newest article is the evidence.
      const newest = new Map<string, BoardResult>();
      for (const a of of(board, "article").filter((a) => a.data.status === "published")) {
        const keyword = a.subject.toLowerCase();
        if (!newest.has(keyword) || newest.get(keyword)!.at < a.at) newest.set(keyword, a);
      }
      return [...newest.entries()].map(([keyword, a]) => ({
          key: keyword,
          title: "Find Reddit threads for a published article",
          reason: `“${a.summary}” is published. A Reddit scan for “${keyword}” finds threads where it would help.`,
          input: { kind: ctx.freshScans ? "fresh" : "ranking", keywords: [keyword] },
          editable: [],
          evidence: [a],
        }));
    },
  },
  {
    id: "stale-audit",
    reads: "audit_completed",
    capability: "seo-audit",
    propose(board, ctx) {
      return of(board, "audit_completed")
        .filter((a) => ctx.now.getTime() - a.at.getTime() > STALE_AUDIT_DAYS * DAY)
        .map((a) => ({
          // Keyed by the audit, so the next stale audit of the same site proposes again.
          key: `${a.subject}:${text(a.data.auditId)}`,
          title: "Audit the site again",
          reason: `${a.subject} was last audited ${Math.floor((ctx.now.getTime() - a.at.getTime()) / DAY)} days ago. A new audit shows what changed and what is still open.`,
          input: { domain: a.subject },
          editable: [],
          evidence: [a],
        }));
    },
  },
  {
    id: "striking-distance-article",
    reads: "keyword_position",
    capability: "seo-article",
    propose(board) {
      const written = new Set(liveArticles(board).map((a) => text(a.data.keyword).toLowerCase()));
      return of(board, "keyword_position")
        .filter((k) => (k.score ?? 0) >= STRIKING.from && (k.score ?? 0) <= STRIKING.to)
        .filter((k) => !written.has(text(k.data.keyword).toLowerCase()))
        .sort((a, b) => (a.score ?? 0) - (b.score ?? 0) || a.key.localeCompare(b.key))
        .map((k) => {
          // The keyword was typed by the organisation, so it is not text from the web.
          const keyword = text(k.data.keyword);
          return {
            key: k.key,
            title: "Write an article for a keyword on page two",
            reason: `${text(k.data.domain)} is at position ${k.score} for “${keyword}”. A focused article on it is the usual way onto page one.`,
            input: { topic: keyword[0].toUpperCase() + keyword.slice(1), keyword, competitors: [] },
            editable: ARTICLE_FIELDS,
            evidence: [k],
          };
        });
    },
  },
  {
    // An article that climbed onto page one gets a SUPPORTING article: a different, related
    // keyword the organisation already tracks, never the climbing keyword again (two articles on
    // one keyword compete with each other). A keyword still on page two is the page-two rule's;
    // there a climb only moves that suggestion up the list (see priorityOf).
    id: "climber-supporting-article",
    reads: "article",
    capability: "seo-article",
    propose(board, ctx) {
      const written = new Set(liveArticles(board).map((a) => text(a.data.keyword).toLowerCase()));
      const published = new Map(of(board, "article").filter((a) => a.data.status === "published").map((a) => [text(a.data.runId), a]));
      const used = new Set<string>();
      const out: Draft[] = [];
      const { trends, commonWords } = ctx.outcomes ?? NO_OUTCOMES;
      const climbs = trends
        .filter((t) => t.gained >= MOVED_PLACES && t.latest >= PAGE_ONE.from && t.latest <= PAGE_ONE.to && published.has(t.runId))
        .sort((a, b) => b.gained - a.gained || a.keyword.localeCompare(b.keyword) || a.runId.localeCompare(b.runId));
      for (const t of climbs) {
        const article = published.get(t.runId)!;
        const head = new Set([t.keyword.toLowerCase(), text(article.data.keyword).toLowerCase()]);
        // A related keyword the organisation tracks, with no article, that is not on pages one or two.
        const [candidate] = of(board, "keyword_position")
          .map((k) => ({ k, keyword: text(k.data.keyword), shared: sharedTokens(text(k.data.keyword), t.keyword, commonWords) }))
          .filter((c) => c.shared.length > 0 && !head.has(c.keyword.toLowerCase()))
          .filter((c) => !written.has(c.keyword.toLowerCase()) && !used.has(c.keyword.toLowerCase()))
          .filter((c) => c.k.score === null || c.k.score > STRIKING.to)
          .sort((a, b) => b.shared.length - a.shared.length || a.keyword.localeCompare(b.keyword));
        if (!candidate) continue; // No related keyword on record: nothing is invented.
        used.add(candidate.keyword.toLowerCase());
        out.push({
          key: `${t.runId}:${t.keyword.toLowerCase()}`,
          title: "Write a supporting article for one that is climbing",
          reason: `“${article.summary}” moved for “${t.keyword}”: position ${citeTrend(t)}. A supporting article on the related keyword “${candidate.keyword}”, which you track and have not written about, strengthens it. It targets a different keyword, so the two do not compete.`,
          input: {
            topic: candidate.keyword[0].toUpperCase() + candidate.keyword.slice(1),
            keyword: candidate.keyword,
            competitors: [],
            source: { kind: "supporting_article", runId: t.runId, keyword: t.keyword },
          },
          editable: ARTICLE_FIELDS,
          // The article is the evidence: its depth is what stops article → climb → article for ever.
          evidence: [article, candidate.k],
        });
      }
      return out;
    },
  },
  {
    id: "stale-positions",
    reads: "position_check",
    capability: "seo-positions",
    propose(board, ctx) {
      return of(board, "position_check")
        .filter((c) => ctx.now.getTime() - c.at.getTime() > STALE_POSITIONS_DAYS * DAY)
        .map((c) => ({
          // Keyed by the check, so the next stale one proposes again.
          key: `check:${text(c.data.checkId)}`,
          title: "Check keyword positions again",
          reason: `Positions were last checked ${Math.floor((ctx.now.getTime() - c.at.getTime()) / DAY)} days ago. A new check shows what moved.`,
          input: {},
          editable: [],
          evidence: [c],
        }));
    },
  },
  {
    id: "article-linkedin-post",
    reads: "article",
    capability: "linkedin-posts",
    propose(board, { now }) {
      const topicOf = (summary: string) => summary.slice(0, 200);
      const covered = new Set(of(board, "linkedin_post").map((p) => text(p.data.topic).toLowerCase()));
      return of(board, "article")
        .filter((a) => a.data.status === "published" && now.getTime() - a.at.getTime() <= LINKEDIN_ARTICLE_DAYS * DAY)
        .filter((a) => !covered.has(topicOf(a.summary).toLowerCase()))
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, LINKEDIN_ARTICLES_AT_ONCE)
        .map((a) => ({
          key: a.key,
          title: "Write a LinkedIn post about a published article",
          reason: `“${a.summary}” is published. A LinkedIn post on the same subject brings it to people who follow you there. You post it yourself.`,
          input: { count: 1, tone: "thought_leader", topic: topicOf(a.summary) },
          editable: [{ name: "topic", label: "Topic" }],
          evidence: [a],
        }));
    },
  },
  {
    // Older than the rule above covers, so one article is never suggested for LinkedIn by both.
    id: "clicks-linkedin-post",
    reads: "article",
    capability: "linkedin-posts",
    propose(board, ctx) {
      return clickWinners(board, ctx, "linkedin_post", LINKEDIN_ARTICLE_DAYS).map((w) => ({
        key: w.a.key,
        title: "Write a LinkedIn post about an article that earns clicks",
        reason: clicksReason(w, "LinkedIn"),
        input: { count: 1, tone: "thought_leader", topic: w.topic },
        editable: [{ name: "topic", label: "Topic" }],
        evidence: [w.a],
      }));
    },
  },
  {
    id: "clicks-x-post",
    reads: "article",
    capability: "x-posts",
    propose(board, ctx) {
      return clickWinners(board, ctx, "x_post", 0).map((w) => ({
        key: w.a.key,
        title: "Write an X post about an article that earns clicks",
        reason: clicksReason(w, "X"),
        input: { count: 1, tone: "insightful", topic: w.topic },
        editable: [{ name: "topic", label: "Topic" }],
        evidence: [w.a],
      }));
    },
  },
];
