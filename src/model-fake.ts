import { MockLanguageModelV4 } from "ai/test";
import type { Brief, Draft, ResearchDossier } from "./schemas";

export type FakeModelOptions = {
  /** Tokens reported per call (input, output). */
  tokens?: { input: number; output: number };
  /** Override pieces of the scripted draft, e.g. to make SEO checks fail. */
  draft?: Partial<Draft>;
  brandVoice?: { passed: boolean; issues: string[] };
  /** Research never answers; it keeps calling tools until something stops it. */
  researchNeverFinishes?: boolean;
};

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Scripted stand-in for a real model (MARKIE_MODEL_PROVIDER=fake, and tests).
 * It recognises which node is calling from the "[node:x]" tag in the system
 * prompt and returns a canned, schema-valid answer.
 */
export function createFakeModel(opts: FakeModelOptions = {}) {
  const tokens = opts.tokens ?? { input: 1000, output: 500 };
  let callId = 0;

  return new MockLanguageModelV4({
    doGenerate: async (call) => {
      const flat = JSON.stringify(call.prompt);
      const node = /\[node:(\w+)\]/.exec(flat)?.[1];
      const keyword = /Target keyword: ([^\\"<]+)/.exec(flat)?.[1]?.trim() ?? "the keyword";
      const sawToolResults = call.prompt.some((m) => m.role === "tool");

      const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value) }];
      const toolCall = (toolName: string, input: unknown) => ({
        type: "tool-call" as const,
        toolCallId: `call_${++callId}`,
        toolName,
        input: JSON.stringify(input),
      });

      let content;
      let finish: "stop" | "tool-calls" = "stop";
      if (node === "research" && opts.researchNeverFinishes && call.toolChoice?.type === "none") {
        content = [{ type: "text" as const, text: "I still need more research." }];
      } else if (node === "research" && sawToolResults && call.toolChoice?.type === "required") {
        // Told to keep using tools: read the first page the stub SERP returns.
        finish = "tool-calls";
        content = [toolCall("fetchCompetitorPage", { url: `https://alpha-guides.example/${slugify(keyword)}` })];
      } else if (node === "research" && (opts.researchNeverFinishes || !sawToolResults)) {
        finish = "tool-calls";
        content = [toolCall("searchSerp", { keyword }), toolCall("getKeywordData", { keyword })];
      } else if (node === "research") {
        content = text({
          keyword,
          serpSummary: `The top results for "${keyword}" are long how-to guides.`,
          competitors: [1, 2, 3].map((i) => ({
            url: `https://competitor-${i}.example/${slugify(keyword)}`,
            title: `Competitor guide ${i}`,
            summary: "Covers definitions, steps and common mistakes.",
            headings: ["What it is", "Step-by-step", "FAQ"],
            wordCount: 1800,
          })),
          contentGaps: ["No worked example", "No checklist"],
          relatedKeywords: [`${keyword} examples`, `${keyword} checklist`],
        } satisfies ResearchDossier);
      } else if (node === "brief") {
        content = text({
          workingTitle: `A practical guide to ${keyword}`,
          searchIntent: "informational",
          audience: "Practitioners new to the topic",
          angle: "Fill the gaps competitors leave: a worked example and a checklist.",
          targetWordCount: 600,
          outline: [
            { heading: `What ${keyword} is`, points: ["Definition", "Why it matters"] },
            { heading: "How to do it", points: ["Steps", "Worked example"] },
            { heading: "Checklist", points: ["Before", "After"] },
          ],
          keywordsToInclude: [keyword, `${keyword} checklist`],
        } satisfies Brief);
      } else if (node === "draft") {
        const para = (n: number) =>
          Array.from({ length: n }, (_, i) => `You can apply step ${i + 1} today and measure the result.`).join(" ");
        content = text({
          title: `A practical guide to ${keyword}`,
          slug: slugify(`guide to ${keyword}`),
          metaDescription: `Learn ${keyword} with a worked example and a checklist you can use today.`.padEnd(60, "."),
          bodyMarkdown: [
            `This guide explains ${keyword} in plain terms. ${para(12)}`,
            `## What ${keyword} is`,
            para(15),
            `## How to do it`,
            para(15),
            `## Checklist`,
            para(15),
          ].join("\n\n"),
          ...opts.draft,
        } satisfies Draft);
      } else if (node === "checks") {
        content = text(opts.brandVoice ?? { passed: true, issues: [] });
      } else {
        throw new Error(`fake model: unknown node in prompt (${node})`);
      }

      return {
        content,
        finishReason: { unified: finish, raw: undefined },
        usage: {
          inputTokens: { total: tokens.input, noCache: tokens.input, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: tokens.output, text: tokens.output, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
