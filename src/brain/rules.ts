import { canRetry } from "../handoffs/audit-to-article";
import { readQuery } from "../reddit/searches";
import type { BoardResult } from "./board";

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

export type RuleContext = { now: Date; freshScans: boolean };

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
];
