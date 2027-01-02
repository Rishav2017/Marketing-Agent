import { z } from "zod";

// String caps matter: everything downstream of research is derived from
// untrusted web content, so no field may carry an unbounded blob forward.
const short = z.string().max(300);
const medium = z.string().max(1500);

/** What started a run, when it was not typed in by hand. Set by server code only. */
export const RunSource = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("audit_finding"),
    auditId: z.guid(),
    issueCode: z.string().min(1).max(60),
    url: z.string().min(1).max(2000),
  }),
  // A supporting article for one that is climbing: which article, and the keyword it climbs for.
  z.object({
    kind: z.literal("supporting_article"),
    runId: z.guid(),
    keyword: z.string().min(2).max(100),
  }),
]);
export type RunSource = z.infer<typeof RunSource>;

export const RunInput = z.object({
  topic: z.string().min(3).max(200),
  keyword: z.string().min(2).max(100),
  // http(s) only, and no commas: a comma means two URLs were pasted as one.
  competitors: z
    .array(z.url({ protocol: /^https?$/ }).refine((u) => !u.includes(","), "one URL per entry"))
    .max(3)
    .default([]),
  source: RunSource.optional(),
});
export type RunInput = z.infer<typeof RunInput>;

// --- research tools (competitor fetch, SERP, keyword data) ---

export const SerpResult = z.object({
  position: z.number().int(),
  url: z.url(),
  title: short,
  snippet: medium,
});
export const SerpData = z.object({ keyword: short, results: z.array(SerpResult).max(10) });
export type SerpData = z.infer<typeof SerpData>;

export const KeywordData = z.object({
  keyword: short,
  searchVolume: z.number().int().nonnegative(),
  difficulty: z.number().min(0).max(100),
  relatedKeywords: z.array(short).max(20),
});
export type KeywordData = z.infer<typeof KeywordData>;

export const CompetitorPage = z.object({
  url: z.url(),
  title: short,
  headings: z.array(short).max(40),
  wordCount: z.number().int().nonnegative(),
  text: z.string().max(12_000),
});
export type CompetitorPage = z.infer<typeof CompetitorPage>;

// --- node outputs ---

// --- grounding: every factual statement downstream rests on one of these ---

export const SourceType = z.enum(["competitor_page", "serp", "keyword_data", "research_note"]);

export const Fact = z.object({
  id: z.string().regex(/^F\d+$/),
  /** What the fact says, in one plain sentence. */
  statement: z.string().min(1).max(400),
  /** The exact figure, when the fact is about one. */
  value: z.string().max(100).optional(),
  sourceType: SourceType,
  sourceUrl: z.url().optional(),
  /** The verbatim snippet or exact data point the fact came from. */
  evidence: z.string().min(1).max(600),
  retrievedAt: z.iso.datetime(),
});
export type Fact = z.infer<typeof Fact>;

/** What the research agent hands back: proposed facts, each with a verbatim quote. */
export const ResearchFindings = z.object({
  facts: z
    .array(
      z.object({
        sourceUrl: z.url(),
        statement: z.string().min(1).max(400),
        quote: z.string().min(1).max(600),
        value: z.string().max(100).optional(),
      }),
    )
    .max(30),
});
export type ResearchFindings = z.infer<typeof ResearchFindings>;

/** The research node's output. Nothing downstream may use anything that is not a Fact in here. */
export const ResearchPayload = z.object({
  keyword: short,
  facts: z.array(Fact).max(80),
  pagesRead: z
    .array(z.object({ url: z.url(), title: short, wordCount: z.number().int().nonnegative() }))
    .max(3),
  pagesFailed: z.array(z.object({ url: z.url(), reason: short })).max(10),
  /** Facts the agent proposed whose quote was not found on the page it named. */
  droppedFacts: z.number().int().nonnegative(),
});
export type ResearchPayload = z.infer<typeof ResearchPayload>;

export const Brief = z.object({
  workingTitle: short,
  searchIntent: short,
  audience: short,
  angle: medium,
  targetWordCount: z.number().int().min(300).max(5000),
  outline: z.array(z.object({ heading: short, points: z.array(short).max(8) })).min(2).max(15),
  keywordsToInclude: z.array(short).max(15),
});
export type Brief = z.infer<typeof Brief>;

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100);

/** A sentence in a block that states something checkable, and the Facts it rests on. */
export const Claim = z.object({
  text: z.string().min(1).max(600),
  factIds: z.array(z.string().max(10)).max(6),
});
export type Claim = z.infer<typeof Claim>;

/** One piece of the article. Consecutive "li" blocks form a list. */
export const Block = z.object({
  kind: z.enum(["h2", "h3", "p", "li"]),
  text: z.string().min(1).max(3000),
  claims: z.array(Claim).max(12).default([]),
});
export type Block = z.infer<typeof Block>;

/** What the draft model writes. */
export const DraftOutput = z.object({
  title: short,
  slug,
  metaDescription: short,
  blocks: z.array(Block).min(3).max(150),
});
export type DraftOutput = z.infer<typeof DraftOutput>;

/**
 * The stored draft. `bodyMarkdown` is rendered from `blocks` by code and is
 * what the SEO checks read and the CMS receives. Drafts written before
 * grounding existed have no `blocks`.
 */
export const Draft = z.object({
  title: short,
  slug,
  metaDescription: short,
  bodyMarkdown: z.string().min(1).max(60_000),
  blocks: z.array(Block).max(150).optional(),
  /** A supporting article only: the published article its last line links to. Set by code (src/nodes/support-link.ts). */
  supports: z.object({ runId: z.guid(), url: z.string().max(2100), title: z.string().max(150) }).optional(),
  /** The version of the organisation's voice guide this was written with; null for the built-in guide. Set by code. */
  voiceVersion: z.number().int().nullable().optional(),
});
export type Draft = z.infer<typeof Draft>;

// --- claim check ---

export const ClaimVerdicts = z.object({
  claims: z.array(z.object({ index: z.number().int(), supported: z.boolean(), reason: short })).max(400),
  /** Checkable statements found in the prose that carry no citation. */
  uncited: z.array(z.object({ sentence: z.string().max(600), reason: short })).max(30),
});
export type ClaimVerdicts = z.infer<typeof ClaimVerdicts>;

export const ClaimFailure = z.object({
  kind: z.enum([
    "unknown_fact",
    "claim_without_fact",
    "claim_not_in_text",
    "number_not_in_fact",
    "uncited_number",
    "uncited_superlative",
    "uncited_statement",
    "not_supported",
  ]),
  where: short,
  text: z.string().max(600),
  detail: z.string().max(400),
});
export type ClaimFailure = z.infer<typeof ClaimFailure>;

export const ClaimCheckReport = z.object({
  passed: z.boolean(),
  /** 1 for the first draft, 2 and 3 for the revisions. */
  attempt: z.number().int(),
  claimsChecked: z.number().int(),
  failures: z.array(ClaimFailure).max(60),
});
export type ClaimCheckReport = z.infer<typeof ClaimCheckReport>;

export const BrandVoiceVerdict = z.object({
  passed: z.boolean(),
  issues: z.array(short).max(10),
});

export const CheckResult = z.object({
  id: z.string(),
  label: z.string(),
  passed: z.boolean(),
  detail: z.string(),
  /** false = shown to the reviewer as a warning; does not fail the report. */
  blocking: z.boolean().optional(),
});
export const ChecksReport = z.object({
  passed: z.boolean(),
  checks: z.array(CheckResult),
});
export type ChecksReport = z.infer<typeof ChecksReport>;

export const ApprovalDecision = z.object({
  approved: z.boolean(),
  decidedBy: z.string().max(200),
  comment: z.string().max(2000).default(""),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

export const PublishPayload = z.object({
  title: short,
  slug: z.string(),
  metaDescription: short,
  bodyMarkdown: z.string(),
});
export type PublishPayload = z.infer<typeof PublishPayload>;

export const PublishResult = z.object({ externalId: z.string(), url: z.string() });
export type PublishResult = z.infer<typeof PublishResult>;

export const RunReport = z.object({
  outcome: z.enum(["published", "rejected", "halted", "needs_human"]),
  reason: z.string().optional(),
  url: z.string().optional(),
  checksPassed: z.boolean().optional(),
  modelSteps: z.number().int(),
  costUsd: z.number(),
  nodes: z.array(z.object({ node: z.string(), status: z.string(), durationMs: z.number() })),
});
export type RunReport = z.infer<typeof RunReport>;

/** Token usage a node reports back so the run budget can be charged. */
export type NodeUsage = { modelSteps: number; inputTokens: number; outputTokens: number };
export const NO_USAGE: NodeUsage = { modelSteps: 0, inputTokens: 0, outputTokens: 0 };
