import { z } from "zod";

// String caps matter: everything downstream of research is derived from
// untrusted web content, so no field may carry an unbounded blob forward.
const short = z.string().max(300);
const medium = z.string().max(1500);

export const RunInput = z.object({
  topic: z.string().min(3).max(200),
  keyword: z.string().min(2).max(100),
  // http(s) only, and no commas: a comma means two URLs were pasted as one.
  competitors: z
    .array(z.url({ protocol: /^https?$/ }).refine((u) => !u.includes(","), "one URL per entry"))
    .max(3)
    .default([]),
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

export const ResearchDossier = z.object({
  keyword: short,
  serpSummary: medium,
  competitors: z
    .array(
      z.object({
        url: z.url(),
        title: short,
        summary: medium,
        headings: z.array(short).max(20),
        wordCount: z.number().int().nonnegative(),
      }),
    )
    .max(3),
  contentGaps: z.array(short).max(10),
  relatedKeywords: z.array(short).max(20),
});
export type ResearchDossier = z.infer<typeof ResearchDossier>;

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

export const Draft = z.object({
  title: short,
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),
  metaDescription: short,
  bodyMarkdown: z.string().min(1).max(60_000),
});
export type Draft = z.infer<typeof Draft>;

export const BrandVoiceVerdict = z.object({
  passed: z.boolean(),
  issues: z.array(short).max(10),
});

export const CheckResult = z.object({
  id: z.string(),
  label: z.string(),
  passed: z.boolean(),
  detail: z.string(),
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
  outcome: z.enum(["published", "rejected", "halted"]),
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
