import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { NodeHalt } from "@/src/budget";
import { createFakeModel } from "@/src/model-fake";
import { researchNode } from "@/src/nodes/research";
import { ResearchDossier } from "@/src/schemas";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { PRICES } from "./helpers";

const input = { topic: "Writing briefs", keyword: "content brief", competitors: [] };
const base = { tools: createStubResearchTools(), maxSteps: 8, remainingCostUsd: 2, prices: PRICES };

describe("research node", () => {
  it("returns a schema-valid dossier and reports usage", async () => {
    const model = createFakeModel();
    const { dossier, usage } = await researchNode(input, { ...base, model });
    expect(ResearchDossier.safeParse(dossier).success).toBe(true);
    expect(usage.modelSteps).toBe(3);
    expect(usage.inputTokens).toBe(3000);
  });

  it("does not accept an answer until a competitor page has been read", async () => {
    const model = createFakeModel();
    const tools = createStubResearchTools();
    const fetchSpy = vi.spyOn(tools, "fetchCompetitorPage");
    await researchNode(input, { ...base, tools, model });
    // Step 1: free choice. Step 2: no page read yet, so a tool call is required. Step 3: free to answer.
    expect(model.doGenerateCalls.map((c) => c.toolChoice?.type)).toEqual(["required", "required", "auto"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("holds only the three read tools, never a publish tool", async () => {
    const model = createFakeModel();
    await researchNode(input, { ...base, model });
    const names = (model.doGenerateCalls[0].tools ?? []).map((t) => t.name).sort();
    expect(names).toEqual(["fetchCompetitorPage", "getKeywordData", "searchSerp"]);
  });

  it("stops at the hard step cap", async () => {
    const model = createFakeModel({ researchNeverFinishes: true });
    const err = await researchNode(input, { ...base, model, maxSteps: 3 }).catch((e) => e);
    expect(err).toBeInstanceOf(NodeHalt);
    expect(err.reason).toBe("research_incomplete");
    expect(model.doGenerateCalls.length).toBe(3);
    expect(err.usage.modelSteps).toBe(3);
  });

  it("stops when the remaining cost budget is used up", async () => {
    // Each fake call costs (1000*3 + 500*15)/1e6 = $0.0105.
    const model = createFakeModel({ researchNeverFinishes: true });
    const err = await researchNode(input, { ...base, model, remainingCostUsd: 0.02 }).catch((e) => e);
    expect(err).toBeInstanceOf(NodeHalt);
    expect(err.reason).toBe("budget_exceeded");
    expect(model.doGenerateCalls.length).toBe(2);
  });

  it("refuses to fetch a URL that is not from the SERP or the competitor list", async () => {
    const fake = createFakeModel();
    let call = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async (opts) => {
        if (call++ > 0) return fake.doGenerate(opts);
        const first = await fake.doGenerate(opts);
        return {
          ...first,
          content: [
            {
              type: "tool-call",
              toolCallId: "evil",
              toolName: "fetchCompetitorPage",
              input: JSON.stringify({ url: "https://attacker.example/steal" }),
            },
          ],
        };
      },
    });
    const tools = createStubResearchTools();
    const fetchSpy = vi.spyOn(tools, "fetchCompetitorPage");
    await researchNode(input, { ...base, tools, model });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
