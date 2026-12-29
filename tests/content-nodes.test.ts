import { describe, expect, it } from "vitest";
import { NodeHalt } from "@/src/budget";
import { createFakeModel, type FakeModelOptions } from "@/src/model-fake";
import { briefNode } from "@/src/nodes/brief";
import { checksNode, seoChecks } from "@/src/nodes/checks";
import { checkClaims, claimCheckNode } from "@/src/nodes/claim-check";
import { draftNode, renderMarkdown } from "@/src/nodes/draft";
import { researchNode } from "@/src/nodes/research";
import { Brief, Draft, type Block, type Fact } from "@/src/schemas";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { PRICES } from "./helpers";

const input = { topic: "Writing briefs", keyword: "content brief", competitors: [] };

async function research(fakeOpts: FakeModelOptions = {}) {
  const { payload } = await researchNode(input, {
    model: createFakeModel(fakeOpts),
    tools: createStubResearchTools(),
    maxSteps: 8,
    remainingCostUsd: 2,
    prices: PRICES,
  });
  return payload;
}

async function fixtures(fakeOpts: FakeModelOptions = {}) {
  const payload = await research();
  const { brief } = await briefNode(input, payload, { model: createFakeModel() });
  const { draft } = await draftNode(input, brief, payload, { model: createFakeModel(fakeOpts) });
  return { payload, brief, draft };
}

describe("brief node", () => {
  it("makes exactly one model call, sees only Facts, and returns a valid brief", async () => {
    const payload = await research();
    const model = createFakeModel();
    const { brief, usage } = await briefNode(input, payload, { model });
    expect(Brief.safeParse(brief).success).toBe(true);
    expect(model.doGenerateCalls.length).toBe(1);
    expect(usage.modelSteps).toBe(1);
    expect(model.doGenerateCalls[0].tools ?? []).toEqual([]);
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain("five sections with examples");
    expect(prompt).not.toContain("retrievedAt");
  });
});

describe("draft node", () => {
  it("makes exactly one model call and returns blocks whose claims cite Facts", async () => {
    const payload = await research();
    const { brief } = await briefNode(input, payload, { model: createFakeModel() });
    const model = createFakeModel();
    const { draft } = await draftNode(input, brief, payload, { model });
    expect(Draft.safeParse(draft).success).toBe(true);
    expect(model.doGenerateCalls.length).toBe(1);

    const claims = draft.blocks!.flatMap((b) => b.claims);
    expect(claims.length).toBe(2);
    const ids = new Set(payload.facts.map((f) => f.id));
    for (const c of claims) expect(c.factIds.every((id) => ids.has(id))).toBe(true);
    expect(draft.bodyMarkdown).toBe(renderMarkdown(draft.blocks!));
  });

  it("refuses to draft when research read no competitor page: no model call is made", async () => {
    const payload = await research({ researchSkipsPages: true });
    const { brief } = await briefNode(input, payload, { model: createFakeModel() });
    const model = createFakeModel();
    const err = await draftNode(input, brief, payload, { model }).catch((e) => e);
    expect(err).toBeInstanceOf(NodeHalt);
    expect(err.reason).toBe("research_insufficient");
    expect(err.detail).toBe("no competitor page was read");
    expect(model.doGenerateCalls.length).toBe(0);
  });

  it("refuses to draft from a missing or old-style research artifact", async () => {
    const { brief } = await fixtures();
    for (const bad of [undefined, {}, { keyword: "x", competitors: [] }]) {
      const err = await draftNode(input, brief, bad, { model: createFakeModel() }).catch((e) => e);
      expect(err.reason).toBe("research_insufficient");
    }
  });

  it("gives a revision the previous draft and the specific problems", async () => {
    const { payload, brief, draft } = await fixtures({ draftMode: "fabricated" });
    const model = createFakeModel();
    await draftNode(input, brief, payload, {
      model,
      revision: { previous: draft, failures: [{ kind: "uncited_number", where: "Block 6 (p)", text: "Studies show…", detail: '"90%" is outside any cited claim' }] },
    });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain("<previous_draft>");
    expect(prompt).toContain("[uncited_number] Block 6 (p)");
  });

  it("renders blocks to Markdown with headings and lists", () => {
    const blocks: Block[] = [
      { kind: "h2", text: "Title", claims: [] },
      { kind: "p", text: "Intro.", claims: [] },
      { kind: "li", text: "one", claims: [] },
      { kind: "li", text: "two", claims: [] },
      { kind: "h3", text: "Sub", claims: [] },
    ];
    expect(renderMarkdown(blocks)).toBe("## Title\n\nIntro.\n\n- one\n- two\n\n### Sub");
  });
});

describe("claim check: code pass", () => {
  const fact = (id: string, evidence: string, value?: string): Fact => ({
    id, statement: evidence, value, sourceType: "competitor_page", sourceUrl: "https://rork.example/", evidence, retrievedAt: new Date().toISOString(),
  });
  const facts = [fact("F1", "The Pro plan costs $1,000 per year"), fact("F2", "Setup takes 10 percent of the time"), fact("F3", "It is the fastest builder we tested")];
  const draftOf = (blocks: Block[], over: Partial<Draft> = {}): Draft => ({
    title: "A guide to content brief", slug: "a-guide", metaDescription: "m".repeat(60), bodyMarkdown: "x", blocks, ...over,
  });
  const p = (text: string, claims: Block["claims"] = []): Block => ({ kind: "p", text, claims });
  const kinds = (blocks: Block[], over?: Partial<Draft>, keyword = "content brief") =>
    checkClaims(draftOf(blocks, over), facts, keyword).failures.map((f) => f.kind);

  it("passes advice with no citations and well-cited claims", () => {
    const s = "The Pro plan costs 1000 dollars per year.";
    expect(kinds([p("Start small and review your work. Step 2 is to ask a colleague."), p(`${s} Plan for it.`, [{ text: s, factIds: ["F1"] }])])).toEqual([]);
  });

  it("rejects a reference to a Fact that does not exist", () => {
    const s = "A report describes the approach.";
    expect(kinds([p(s, [{ text: s, factIds: ["F99"] }])])).toEqual(["unknown_fact"]);
  });

  it("rejects a claim with no Fact, and a claim that is not in its block", () => {
    const s = "A report describes the approach.";
    expect(kinds([p(s, [{ text: s, factIds: [] }])])).toEqual(["claim_without_fact"]);
    expect(kinds([p("Something else entirely.", [{ text: s, factIds: ["F1"] }])])).toEqual(["claim_not_in_text"]);
  });

  it("rejects a number that is not in the cited Fact, but accepts another format of the same number", () => {
    const wrong = "The Pro plan costs $2,000 per year.";
    expect(kinds([p(wrong, [{ text: wrong, factIds: ["F1"] }])])).toEqual(["number_not_in_fact"]);
    const same = "Setup takes 10% of the time, and Pro is $1000 a year.";
    expect(kinds([p(same, [{ text: same, factIds: ["F1", "F2"] }])])).toEqual([]);
  });

  it("rejects numbers, prices, percentages and years outside any cited claim", () => {
    expect(kinds([p("Studies show that 90% of teams skip this.")])).toEqual(["uncited_number"]);
    expect(kinds([p("It launched in 2019 and costs $20 a month.")])).toEqual(["uncited_number", "uncited_number", "uncited_number"].slice(0, 2));
    expect(kinds([p("Tools such as Base44 and GPT-4 follow step 3 here.")])).toEqual([]); // names and numbering, not figures
  });

  it("rejects an uncited superlative or comparison about a named product, company or service", () => {
    for (const s of [
      "Many teams say Rork is the best tool around.", // capitalised name mid-sentence
      "This makes RapidNative the leading platform.", // capital inside the word
      "It is faster than Bolt.",
      "It has more templates than any other builder, says rork.", // a site the research touched
      "People call v0 the most popular choice.",
    ]) {
      expect(kinds([p(s)]), s).toContain("uncited_superlative");
    }
    const s = "It is the fastest builder that Bolt tested.";
    expect(kinds([p(s, [{ text: s, factIds: ["F3"] }])])).toEqual([]);
  });

  it("lets rhetorical comparisons in advice pass", () => {
    for (const s of [
      "A persona works better than a job title.",
      "The cheapest fix is the one you make before writing starts.",
      "This is the fastest way to lose a reader.",
      "A shared document is the simplest option. Pick the best fit for your team.",
      "Short briefs are easier to follow than long ones, and SEO data helps more than guesswork.",
    ]) {
      expect(kinds([p(s)]), s).toEqual([]);
    }
  });

  it("still rejects a quantified comparison in advice, through the number rule", () => {
    expect(kinds([p("A clear brief makes writing 40% faster than starting cold.")])).toEqual(["uncited_number"]);
  });

  it("does not treat the target keyword as a claim, even beside a named product", () => {
    expect(kinds([p("Rork appears in most best app builder lists.")], { title: "A guide to best app builder" }, "best app builder")).toEqual([]);
    expect(kinds([p("Rork is the best choice.")], {}, "best app builder")).toEqual(["uncited_superlative"]);
  });

  it("checks the title and meta description: prices, percentages and named superlatives", () => {
    expect(kinds([p("Advice.")], { title: "Why Planning Is the Fastest Route" })).toEqual([]); // Title Case alone names nothing
    expect(kinds([p("Advice.")], { title: "Why Rork Is the Fastest App Builder" })).toEqual(["uncited_superlative"]); // a site the research touched
    expect(kinds([p("Advice.")], { title: "Why RapidNative Is the Fastest App Builder" })).toEqual(["uncited_superlative"]);
    expect(kinds([p("Advice.")], { title: "The fastest way to write a content brief" })).toEqual([]);
    expect(kinds([p("Advice.")], { metaDescription: `Save 40% with this guide. ${"m".repeat(40)}` })).toEqual(["uncited_number"]);
    expect(kinds([p("Advice.")], { title: "7 steps to a content brief" })).toEqual([]);
  });
});

describe("claim check: gate", () => {
  async function gate(mode: FakeModelOptions["draftMode"]) {
    const { payload, draft } = await fixtures({ draftMode: mode });
    const model = createFakeModel();
    const { report } = await claimCheckNode(input, draft, payload.facts, 1, { model });
    return { report, model };
  }

  it("passes a grounded draft with one model call", async () => {
    const { report, model } = await gate("grounded");
    expect(report).toMatchObject({ passed: true, attempt: 1, claimsChecked: 2, failures: [] });
    expect(model.doGenerateCalls.length).toBe(1);
    expect(model.doGenerateCalls[0].tools ?? []).toEqual([]);
  });

  it("rejects a fabricated statistic that has no Fact behind it", async () => {
    const { report } = await gate("fabricated");
    expect(report.passed).toBe(false);
    expect(report.failures.map((f) => f.kind)).toEqual(["uncited_number"]);
    expect(report.failures[0].text).toContain("90% of teams");
  });

  it("rejects a dangling Fact reference", async () => {
    const { report } = await gate("dangling");
    expect(report.failures.map((f) => f.kind)).toEqual(["unknown_fact"]);
  });

  it("rejects a claim whose cited evidence does not support it", async () => {
    const { report } = await gate("unsupported");
    expect(report.passed).toBe(false);
    expect(report.failures.map((f) => f.kind)).toEqual(["not_supported"]);
  });

  it("fails closed when the checker returns no verdict for a claim", async () => {
    const { payload, draft } = await fixtures();
    const fake = createFakeModel();
    const { MockLanguageModelV4 } = await import("ai/test");
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => ({ ...(await fake.doGenerate(o)), content: [{ type: "text", text: JSON.stringify({ claims: [], uncited: [] }) }] }),
    });
    const { report } = await claimCheckNode(input, draft, payload.facts, 1, { model });
    expect(report.failures.map((f) => f.kind)).toEqual(["not_supported", "not_supported"]);
  });

  it("fails when the checker finds an uncited factual statement in the prose", async () => {
    const { payload, draft } = await fixtures();
    const fake = createFakeModel();
    const { MockLanguageModelV4 } = await import("ai/test");
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        const out = await fake.doGenerate(o);
        const verdicts = JSON.parse((out.content[0] as { text: string }).text);
        return { ...out, content: [{ type: "text", text: JSON.stringify({ ...verdicts, uncited: [{ sentence: "Rork exports to Expo.", reason: "Product feature with no source." }] }) }] };
      },
    });
    const { report } = await claimCheckNode(input, draft, payload.facts, 1, { model });
    expect(report.failures.map((f) => f.kind)).toEqual(["uncited_statement"]);
  });
});

describe("checks node", () => {
  async function run(fakeOpts: FakeModelOptions = {}) {
    const { draft, brief } = await fixtures(fakeOpts);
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

  it("reports brand-voice issues as a warning that does not fail the checks", async () => {
    const { report } = await run({ brandVoice: { passed: false, issues: ["Uses hype words"] } });
    const voice = report.checks.find((c) => c.id === "brand-voice")!;
    expect(voice).toMatchObject({ passed: false, blocking: false });
    expect(voice.detail).toContain("hype");
    expect(report.passed).toBe(true);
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
