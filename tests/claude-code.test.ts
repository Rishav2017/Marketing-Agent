import { generateText, Output } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createClaudeCodeModel } from "@/src/model-claude-code";
import { createFakeModel } from "@/src/model-fake";
import { briefNode } from "@/src/nodes/brief";
import { checksNode } from "@/src/nodes/checks";
import { claimCheckNode } from "@/src/nodes/claim-check";
import { draftNode } from "@/src/nodes/draft";
import { researchNode } from "@/src/nodes/research";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { PRICES } from "./helpers";

const usage = { input_tokens: 10, cache_creation_input_tokens: 90, cache_read_input_tokens: 0, output_tokens: 20 };
const reply = (structured_output: unknown) => JSON.stringify({ is_error: false, structured_output, usage });
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

describe("claude-code model provider", () => {
  it("runs claude -p with every Claude Code capability switched off", async () => {
    const calls: { args: string[]; stdin: string }[] = [];
    const model = createClaudeCodeModel({
      modelId: "sonnet",
      run: async (args, stdin) => {
        calls.push({ args, stdin });
        return reply({ capital: "Paris" });
      },
    });
    const result = await generateText({
      model,
      system: "Answer briefly.",
      prompt: "Capital of France?",
      output: Output.object({ schema: z.object({ capital: z.string() }) }),
    });

    expect(result.output).toEqual({ capital: "Paris" });
    expect(result.usage.inputTokens).toBe(100);
    expect(result.usage.outputTokens).toBe(20);

    const { args, stdin } = calls[0];
    expect(args[0]).toBe("-p");
    expect(flag(args, "--tools")).toBe("");
    expect(flag(args, "--setting-sources")).toBe("");
    expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--disable-slash-commands"]));
    expect(flag(args, "--model")).toBe("sonnet");
    expect(flag(args, "--system-prompt")).toContain("Answer briefly.");
    expect(JSON.parse(flag(args, "--json-schema")).properties.capital.type).toBe("string");
    expect(stdin).toBe("Capital of France?");
  });

  it("drives the research tool loop: only the pipeline's tools are offered and run", async () => {
    const dossier = JSON.parse(
      (await createFakeModel().doGenerate({
        prompt: [
          { role: "system", content: "[node:research]" },
          { role: "user", content: [{ type: "text", text: "Target keyword: content brief" }] },
          { role: "tool", content: [] },
        ],
      } as never)).content.map((c) => (c.type === "text" ? c.text : "")).join(""),
    );
    const calls: { args: string[]; stdin: string }[] = [];
    const model = createClaudeCodeModel({
      run: async (args, stdin) => {
        calls.push({ args, stdin });
        if (calls.length === 1) return reply({ toolCalls: [{ name: "searchSerp", input: { keyword: "content brief" } }] });
        if (calls.length === 2)
          return reply({ toolCalls: [{ name: "fetchCompetitorPage", input: { url: "https://alpha-guides.example/content-brief" } }] });
        return reply({ toolCalls: [], final: dossier });
      },
    });

    const { payload: out, usage: used } = await researchNode(
      { topic: "Briefs", keyword: "content brief", competitors: [] },
      { model, tools: createStubResearchTools(), maxSteps: 8, remainingCostUsd: 2, prices: PRICES },
    );

    expect(out.keyword).toBe("content brief");
    expect(out.facts.filter((f) => f.sourceType === "competitor_page").length).toBe(3);
    expect(used.modelSteps).toBe(3);
    // While no page has been read, the schema forces a tool call and offers no way to answer.
    const forced = JSON.parse(flag(calls[1].args, "--json-schema")).properties;
    expect(forced.toolCalls.minItems).toBe(1);
    expect(forced.final).toBeUndefined();
    expect(JSON.parse(flag(calls[2].args, "--json-schema")).properties.final).toBeDefined();
    const offered = JSON.parse(flag(calls[0].args, "--json-schema")).properties.toolCalls.items.properties.name.enum;
    expect(offered.sort()).toEqual(["fetchCompetitorPage", "getKeywordData", "searchSerp"]);
    // The tool result comes back to the model as fenced data on the next call.
    expect(calls[1].stdin).toContain('<tool_result');
    expect(calls[1].stdin).toContain("alpha-guides.example");
  });

  it("surfaces a CLI failure without retrying silently", async () => {
    const model = createClaudeCodeModel({
      run: async () => JSON.stringify({ is_error: true, result: "Not logged in" }),
    });
    await expect(generateText({ model, prompt: "hi" })).rejects.toThrow(/Not logged in/);
  });
});

// Calls the real CLI. Run with: MARKIE_LIVE_CLAUDE=1 pnpm vitest run tests/claude-code.test.ts
describe.skipIf(!process.env.MARKIE_LIVE_CLAUDE)("claude-code provider, live", () => {
  it("runs research, brief, draft, claim check and checks on the real claude -p", { timeout: 1_500_000 }, async () => {
    const model = createClaudeCodeModel({ modelId: process.env.MARKIE_MODEL_ID });
    const input = { topic: "How to write a content brief", keyword: "content brief", competitors: [] };

    const { payload, usage } = await researchNode(input, {
      model,
      tools: createStubResearchTools(),
      maxSteps: 8,
      remainingCostUsd: 5,
      prices: PRICES,
    });
    const pageFacts = payload.facts.filter((f) => f.sourceType === "competitor_page");
    console.log("research:", usage, "| page facts:", pageFacts.length, "| dropped:", payload.droppedFacts);
    expect(pageFacts.length).toBeGreaterThanOrEqual(2);

    const { brief } = await briefNode(input, payload, { model });
    console.log("brief:", brief.workingTitle, "|", brief.targetWordCount, "words");
    let { draft } = await draftNode(input, brief, payload, { model });
    let grounding;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const claims = draft.blocks!.flatMap((b) => b.claims);
      console.log(`draft ${attempt}:`, draft.title, "|", draft.bodyMarkdown.split(/\s+/).length, "words |", claims.length, "claims");
      grounding = (await claimCheckNode({ keyword: input.keyword, keywordsToInclude: brief.keywordsToInclude }, draft, payload.facts, attempt, { model })).report;
      console.log(`claim check ${attempt}:`, grounding.passed ? "passed" : "FAILED", grounding.failures.map((f) => `${f.kind}: ${f.text.slice(0, 90)} (${f.detail.slice(0, 90)})`));
      if (grounding.passed || attempt === 3) break;
      draft = (await draftNode(input, brief, payload, { model, revision: { previous: draft, failures: grounding.failures } })).draft;
    }
    console.log("cited:", draft.blocks!.flatMap((b) => b.claims).map((c) => `${c.factIds.join("+")}: ${c.text.slice(0, 100)}`));
    const { report } = await checksNode(input, draft, brief, { model });
    console.log("checks:", report.checks.map((c) => `${c.passed ? "ok" : "FAIL"} ${c.id}`).join(", "));
    expect(report.checks.length).toBe(8);
  });
});
