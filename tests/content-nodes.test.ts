import { describe, expect, it } from "vitest";
import { createFakeModel } from "@/src/model-fake";
import { briefNode } from "@/src/nodes/brief";
import { checksNode, seoChecks } from "@/src/nodes/checks";
import { draftNode } from "@/src/nodes/draft";
import { researchNode } from "@/src/nodes/research";
import { Brief, Draft } from "@/src/schemas";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { PRICES } from "./helpers";

const input = { topic: "Writing briefs", keyword: "content brief", competitors: [] };

async function fixtures(fakeOpts = {}) {
  const model = createFakeModel(fakeOpts);
  const { dossier } = await researchNode(input, {
    model: createFakeModel(),
    tools: createStubResearchTools(),
    maxSteps: 8,
    remainingCostUsd: 2,
    prices: PRICES,
  });
  return { model, dossier };
}

describe("brief node", () => {
  it("makes exactly one model call and returns a valid brief", async () => {
    const { model, dossier } = await fixtures();
    const { brief, usage } = await briefNode(input, dossier, { model });
    expect(Brief.safeParse(brief).success).toBe(true);
    expect(model.doGenerateCalls.length).toBe(1);
    expect(usage.modelSteps).toBe(1);
    expect(model.doGenerateCalls[0].tools ?? []).toEqual([]);
  });
});

describe("draft node", () => {
  it("makes exactly one model call and returns a valid draft", async () => {
    const { model, dossier } = await fixtures();
    const { brief } = await briefNode(input, dossier, { model: createFakeModel() });
    const { draft } = await draftNode(input, brief, { model });
    expect(Draft.safeParse(draft).success).toBe(true);
    expect(model.doGenerateCalls.length).toBe(1);
  });
});

describe("checks node", () => {
  async function run(fakeOpts = {}) {
    const { dossier } = await fixtures();
    const { brief } = await briefNode(input, dossier, { model: createFakeModel() });
    const { draft } = await draftNode(input, brief, { model: createFakeModel(fakeOpts) });
    const model = createFakeModel(fakeOpts);
    const result = await checksNode(input, draft, brief, { model });
    return { ...result, model, draft, brief };
  }

  it("passes a good draft with one model call", async () => {
    const { report, model } = await run();
    expect(report.checks.filter((c) => !c.passed)).toEqual([]);
    expect(report.passed).toBe(true);
    expect(model.doGenerateCalls.length).toBe(1);
  });

  it("fails SEO checks when the keyword is missing from the title", async () => {
    const { report } = await run({ draft: { title: "A guide to something else" } });
    expect(report.passed).toBe(false);
    expect(report.checks.find((c) => c.id === "keyword-in-title")?.passed).toBe(false);
  });

  it("fails when the brand-voice judge finds issues", async () => {
    const { report } = await run({ brandVoice: { passed: false, issues: ["Uses hype words"] } });
    expect(report.passed).toBe(false);
    expect(report.checks.find((c) => c.id === "brand-voice")?.detail).toContain("hype");
  });

  it("seoChecks flags a short article and a long meta description", async () => {
    const { draft, brief } = await run();
    const checks = seoChecks(
      { ...draft, bodyMarkdown: "content brief. Too short.", metaDescription: "x".repeat(200) },
      brief,
      "content brief",
    );
    const failed = checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failed).toEqual(expect.arrayContaining(["word-count", "meta-description", "h2-count"]));
  });
});
