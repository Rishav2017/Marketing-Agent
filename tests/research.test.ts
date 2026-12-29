import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { NodeHalt } from "@/src/budget";
import { createFakeModel } from "@/src/model-fake";
import { researchNode, researchShortfall } from "@/src/nodes/research";
import { ResearchPayload } from "@/src/schemas";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { PRICES } from "./helpers";

const input = { topic: "Writing briefs", keyword: "content brief", competitors: [] };
const base = { tools: createStubResearchTools(), maxSteps: 8, remainingCostUsd: 2, prices: PRICES };

describe("research node", () => {
  it("returns a payload of Facts with sources and evidence, and reports usage", async () => {
    const model = createFakeModel();
    const { payload, usage } = await researchNode(input, { ...base, model });
    expect(ResearchPayload.safeParse(payload).success).toBe(true);
    expect(usage.modelSteps).toBe(3);
    expect(usage.inputTokens).toBe(3000);

    const types = (t: string) => payload.facts.filter((f) => f.sourceType === t);
    expect(types("keyword_data").map((f) => f.value)).toEqual(expect.arrayContaining(["2400", "38"]));
    expect(types("serp").length).toBe(3);
    expect(types("competitor_page").length).toBe(3);
    expect(payload.facts.map((f) => f.id)).toEqual(payload.facts.map((_, i) => `F${i + 1}`));
    for (const f of types("competitor_page")) {
      expect(f.sourceUrl).toBe("https://alpha-guides.example/content-brief");
      expect(f.evidence.length).toBeGreaterThan(14);
    }
    expect(payload.pagesRead.map((p) => p.url)).toEqual(["https://alpha-guides.example/content-brief"]);
    expect(researchShortfall(input, payload)).toBeNull();
  });

  it("drops a fact whose quote is not on the page it names", async () => {
    const { payload } = await researchNode(input, { ...base, model: createFakeModel({ researchInventsQuote: true }) });
    expect(payload.droppedFacts).toBe(1);
    expect(payload.facts.some((f) => f.statement.includes("40,000"))).toBe(false);
    expect(payload.facts.filter((f) => f.sourceType === "competitor_page").length).toBe(3);
  });

  it("keeps a fact whose quote differs from the page only in formatting", async () => {
    const tools = createStubResearchTools();
    vi.spyOn(tools, "fetchCompetitorPage").mockImplementation(async (url) => ({
      url,
      title: "Pricing",
      headings: [],
      wordCount: 40,
      text: "The Pro plan costs  $1,000 per year,\n which is 10 percent less than before. It recommends starting with a clear goal and a named audience. It explains the topic in five sections with examples.",
    }));
    const fake = createFakeModel();
    const model = new MockLanguageModelV4({
      doGenerate: async (opts) => {
        const out = await fake.doGenerate(opts);
        if (out.content[0].type !== "text") return out;
        return {
          ...out,
          content: [{
            type: "text",
            text: JSON.stringify({
              facts: [
                { sourceUrl: "https://alpha-guides.example/content-brief", statement: "Pro costs $1000 a year.", quote: "the pro plan costs 1000 dollars per year, which is 10% less than before", value: "$1000" },
                { sourceUrl: "https://alpha-guides.example/content-brief", statement: "It starts with a goal.", quote: "starting with a clear goal and a named audience" },
              ],
            }),
          }],
        };
      },
    });
    const { payload } = await researchNode(input, { ...base, tools, model });
    expect(payload.droppedFacts).toBe(0);
    expect(payload.facts.find((f) => f.statement.startsWith("Pro costs"))?.value).toBe("$1000");
  });

  it("records an explicit Fact when every page fails to load, instead of staying silent", async () => {
    const tools = createStubResearchTools();
    vi.spyOn(tools, "fetchCompetitorPage").mockRejectedValue(new Error("timed out"));
    const { payload } = await researchNode(input, { ...base, tools, model: createFakeModel() });
    const note = payload.facts.find((f) => f.sourceType === "research_note");
    expect(note?.statement).toBe("No competitor page could be read for this keyword.");
    expect(note?.evidence).toContain("timed out");
    expect(payload.pagesRead).toEqual([]);
    expect(researchShortfall(input, payload)).toBeNull(); // explicit and reasoned, so allowed
  });

  it("falls short when the agent simply never read a page", async () => {
    const { payload } = await researchNode(input, { ...base, model: createFakeModel({ researchSkipsPages: true }) });
    expect(payload.pagesRead).toEqual([]);
    expect(payload.facts.some((f) => f.sourceType === "research_note")).toBe(false);
    expect(researchShortfall(input, payload)).toBe("no competitor page was read");
  });

  it("falls short when a supplied competitor was not read, or too few facts were verified", async () => {
    const { payload } = await researchNode(input, { ...base, model: createFakeModel() });
    expect(researchShortfall({ ...input, competitors: ["https://mine.example/page"] }, payload)).toBe(
      "none of the supplied competitor URLs was read",
    );
    const thin = { ...payload, facts: payload.facts.filter((f) => f.sourceType !== "competitor_page").concat(payload.facts.filter((f) => f.sourceType === "competitor_page").slice(0, 1)) };
    expect(researchShortfall(input, thin)).toMatch(/only 1 verified fact/);
    expect(researchShortfall(input, { keyword: "x", serpSummary: "old dossier shape" })).toMatch(/no usable payload/);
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
