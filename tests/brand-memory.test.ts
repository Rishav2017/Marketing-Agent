import { describe, expect, it } from "vitest";
import { audienceOf, loadBrand } from "@/src/brand/brand";
import { articleVerdict, listMemory, loadPast, refreshMemory } from "@/src/brand/memory";
import { DEFAULT_VOICE, loadVoice, saveVoice, voiceText, VoiceInput } from "@/src/brand/voice";
import { NO_OUTCOMES, type OutcomeSignals } from "@/src/brain/outcomes";
import type { Db } from "@/src/db/client";
import { createFakeModel } from "@/src/model-fake";
import { briefNode } from "@/src/nodes/brief";
import { checksNode } from "@/src/nodes/checks";
import { checkClaims } from "@/src/nodes/claim-check";
import { draftNode } from "@/src/nodes/draft";
import { researchNode } from "@/src/nodes/research";
import { recordOutcomes, type OutcomeInput } from "@/src/outcomes/store";
import { saveProfile } from "@/src/reddit/profile";
import { sourceText, unknownFigures } from "@/src/social/checks";
import { loadSource } from "@/src/social/run";
import { loadStrategy, saveStrategy } from "@/src/strategy/strategy";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { createTestDb, ORG, OTHER_ORG, PRICES } from "./helpers";

const NOW = new Date("2027-03-01T12:00:00Z");
const GUIDE = { guide: "Write like a patient engineer.\nNo jokes.", always: ['Say "you"', "  Give one example  ", ""], never: ["Exclamation marks"] };
const voice = (db: Db, over: Partial<typeof GUIDE> = {}, orgId = ORG) => db.withOrg(orgId, (tx) => saveVoice(tx, orgId, VoiceInput.parse({ ...GUIDE, ...over }), "owner@acme.test"));
const strategy = (db: Db, over: object = {}, orgId = ORG) =>
  db.withOrg(orgId, (tx) =>
    saveStrategy(
      tx,
      orgId,
      { goal: "search_traffic", target: "", split: { seo: 50, reddit: 10, linkedin: 10, facebook: 10, x: 10, ads: 10 }, audienceRole: "Founders", audienceCompany: "Startups", audienceProblem: "", positioning: "Ships a first app in 30 days.", ...over },
      "owner@acme.test",
    ),
  );
const profile = (db: Db, orgId = ORG) =>
  db.withOrg(orgId, (tx) =>
    saveProfile(tx, orgId, { productName: "Acme", description: "Acme builds mobile apps from a description.", audience: "Anyone with an idea", keywords: ["app builder"], competitors: [], subreddits: [] }),
  );

/** A published article with its "published" outcome, and whatever else it measured. */
async function article(db: Db, topic: string, keyword: string, day: string, more: (id: string) => OutcomeInput[] = () => [], orgId = ORG) {
  return db.withOrg(orgId, async (tx) => {
    const [r] = await tx.query<{ id: string }>(`insert into runs (org_id, topic, keyword, status) values ($1, $2, $3, 'published') returning id`, [orgId, topic, keyword]);
    const target = { artifactType: "article" as const, artifactId: r.id };
    await recordOutcomes(tx, orgId, [{ target, metric: "published", day, source: "markie", value: 1 }, ...more(r.id)]);
    return r.id;
  });
}
const rank = (id: string, keyword: string, day: string, value: number): OutcomeInput => ({ target: { artifactType: "article", artifactId: id }, metric: "rank", dimension: keyword, day, source: "position_check", value });
const clicks = (id: string, day: string, value: number): OutcomeInput => ({ target: { artifactType: "article", artifactId: id }, metric: "search_clicks", day, source: "search_console", value });

describe("the voice guide", () => {
  it("is versioned per organisation, and a saved version cannot be changed", async () => {
    const { db } = await createTestDb();
    expect(await db.withOrg(ORG, (tx) => loadVoice(tx))).toBeNull();
    expect(await voice(db)).toBe(1);
    expect(await voice(db, { guide: "Second guide." })).toBe(2);
    expect(await voice(db, { guide: "The other organisation's guide." }, OTHER_ORG)).toBe(1);

    const current = (await db.withOrg(ORG, (tx) => loadVoice(tx)))!;
    expect(current).toMatchObject({ version: 2, guide: "Second guide.", always: ['Say "you"', "Give one example"], never: ["Exclamation marks"], savedBy: "owner@acme.test" });
    expect((await db.withOrg(OTHER_ORG, (tx) => loadVoice(tx)))!.guide).toBe("The other organisation's guide.");
    await expect(db.withOrg(ORG, (tx) => tx.query(`update brand_voices set guide = 'x'`))).rejects.toThrow(/permission denied/);
    await expect(db.withOrg(ORG, (tx) => tx.query(`delete from brand_voices`))).rejects.toThrow(/permission denied/);
  });

  it("refuses an empty guide, an over-long one and too many lines", () => {
    expect(VoiceInput.safeParse({ guide: "  ", always: [], never: [] }).success).toBe(false);
    expect(VoiceInput.safeParse({ guide: "x".repeat(4001), always: [], never: [] }).success).toBe(false);
    expect(VoiceInput.safeParse({ guide: "ok", always: Array.from({ length: 13 }, (_, i) => `line ${i}`), never: [] }).success).toBe(false);
    expect(VoiceInput.parse({ guide: "one\r\ntwo\u0007", always: ["a", "a"], never: [] })).toEqual({ guide: "one\ntwo", always: ["a"], never: [] });
  });

  it("reads as the guide plus its lists, and as the built-in guide when none is saved", () => {
    expect(voiceText(null)).toBe(DEFAULT_VOICE);
    expect(voiceText({ guide: "Be plain.", always: ["Say you"], never: ["Jokes", "Hype"] })).toBe("Be plain.\n\nAlways:\n- Say you\n\nNever:\n- Jokes\n- Hype");
    expect(voiceText({ guide: "Be plain.", always: [], never: [] })).toBe("Be plain.");
  });

  it("a strategy notes the voice guide that was current when it was saved", async () => {
    const { db } = await createTestDb();
    await strategy(db);
    expect((await db.withOrg(ORG, (tx) => loadStrategy(tx)))!.brandVoiceRef).toBeNull();
    await voice(db);
    await voice(db, {}, OTHER_ORG);
    await voice(db, {}, OTHER_ORG);
    await strategy(db);
    expect((await db.withOrg(ORG, (tx) => loadStrategy(tx)))!.brandVoiceRef).toBe("v1");
  });
});

describe("who the organisation sells to", () => {
  it("comes from the strategy, and from the product profile only until a strategy says", async () => {
    expect(audienceOf(null, "Anyone with an idea")).toBe("Anyone with an idea");
    expect(audienceOf({ audienceRole: "", audienceCompany: "", audienceProblem: "" }, "Anyone with an idea")).toBe("Anyone with an idea");
    expect(audienceOf({ audienceRole: "Founders", audienceCompany: "", audienceProblem: "No developer" }, "Anyone with an idea")).toBe("Role: Founders. Main problem: No developer");

    const { db } = await createTestDb();
    await profile(db);
    const before = (await db.withOrg(ORG, (tx) => loadSource(tx)))!;
    expect(before.product.audience).toBe("Anyone with an idea");
    expect(before.voice).toBe(DEFAULT_VOICE);
    expect(before).not.toHaveProperty("positioning");

    await strategy(db);
    await voice(db);
    const after = (await db.withOrg(ORG, (tx) => loadSource(tx, "linkedin")))!;
    expect(after.product.audience).toBe("Role: Founders. Company: Startups");
    expect(after.positioning).toBe("Ships a first app in 30 days.");
    expect(after.voice).toContain("Write like a patient engineer.");
    expect(after.voice).toContain("Never:\n- Exclamation marks");
    // A figure the organisation gave in its positioning is its own.
    expect([...unknownFigures("Ships a first app in 30 days, 40% faster.", sourceText(after))]).toEqual(["40%"]);
  });
});

describe("the verdict on an article", () => {
  const signals = (over: Partial<OutcomeSignals>): OutcomeSignals => ({ ...NO_OUTCOMES, ...over });
  const trend = (runId: string, first: number, latest: number) => ({ runId, keyword: "app builder", first, firstDay: "2027-01-05", latest, latestDay: "2027-02-20", gained: first - latest });

  it("worked on a climb of three places or more, flopped on a slip, and says so with the figures", () => {
    expect(articleVerdict("a", "2027-02-20", signals({ trends: [trend("a", 14, 8)] }), NOW)).toEqual({ verdict: "worked", evidence: '"app builder" climbed from 14 on 5 Jan → 8 on 20 Feb' });
    expect(articleVerdict("a", "2027-02-20", signals({ trends: [trend("a", 8, 15)] }), NOW)).toEqual({ verdict: "flopped", evidence: '"app builder" slipped from 8 on 5 Jan → 15 on 20 Feb' });
    // Two places is noise, and another article's climb is not this one's.
    expect(articleVerdict("a", "2027-02-20", signals({ trends: [trend("a", 10, 8), trend("b", 20, 5)] }), NOW).verdict).toBe("early");
  });

  it("worked on clicks above the organisation's median, and only when there is a median", () => {
    const clicksOf = new Map([["a", 90], ["b", 10], ["c", 20]]);
    expect(articleVerdict("a", "2027-02-20", signals({ clicks: clicksOf, medianClicks: 20 }), NOW)).toEqual({ verdict: "worked", evidence: "90 clicks from search in 28 days, above your median of 20" });
    expect(articleVerdict("c", "2027-02-20", signals({ clicks: clicksOf, medianClicks: 20 }), NOW).verdict).toBe("early");
    expect(articleVerdict("a", "2027-02-20", signals({ clicks: clicksOf, medianClicks: null }), NOW).verdict).toBe("early");
  });

  it("flopped on no clicks only when it is old enough and click data is collected at all", () => {
    const others = new Map([["b", 10]]);
    expect(articleVerdict("a", "2027-01-15", signals({ clicks: others }), NOW)).toEqual({ verdict: "flopped", evidence: "no clicks from search in the last 28 days" });
    // Published two weeks ago: too early.
    expect(articleVerdict("a", "2027-02-15", signals({ clicks: others }), NOW).verdict).toBe("early");
    // Nothing reads clicks for this organisation: absence of data is not a flop.
    expect(articleVerdict("a", "2027-01-15", NO_OUTCOMES, NOW)).toEqual({ verdict: "early", evidence: "Not enough measurements yet." });
  });

  it("is mixed when the evidence points both ways", () => {
    const v = articleVerdict("a", "2027-01-15", signals({ trends: [trend("a", 14, 8)], clicks: new Map([["b", 10]]) }), NOW);
    expect(v.verdict).toBe("mixed");
    expect(v.evidence).toContain("climbed");
    expect(v.evidence).toContain("no clicks");
  });
});

describe("campaign memory", () => {
  async function seed(db: Db) {
    const climber = await article(db, "How to pick an AI app builder", "ai app builder", "2027-01-10", (id) => [rank(id, "ai app builder", "2027-02-01", 14), rank(id, "ai app builder", "2027-02-20", 8)]);
    const slipper = await article(db, "App store fees\u0007 explained", "app store fees", "2027-01-12", (id) => [rank(id, "app store fees", "2027-02-01", 6), rank(id, "app store fees", "2027-02-20", 12)]);
    const fresh = await article(db, "Naming an app", "app name ideas", "2027-02-25");
    return { climber, slipper, fresh };
  }

  it("is built by code from outcomes, one line per thing that went out, and replaces itself", async () => {
    const { db } = await createTestDb();
    const ids = await seed(db);
    expect(await db.withOrg(ORG, (tx) => refreshMemory(tx, ORG, NOW))).toBe(3);
    expect(await db.withOrg(ORG, (tx) => refreshMemory(tx, ORG, NOW))).toBe(3);
    const memory = await db.withOrg(ORG, (tx) => listMemory(tx));
    expect(memory.map((m) => [m.artifactId, m.channel, m.verdict])).toEqual([
      [ids.fresh, "seo", "early"],
      [ids.slipper, "seo", "flopped"],
      [ids.climber, "seo", "worked"],
    ]);
    expect(memory[1]).toMatchObject({ subject: "App store fees explained", keyword: "app store fees", day: "2027-01-12", evidence: '"app store fees" slipped from 6 on 1 Feb → 12 on 20 Feb' });

    // A later reading changes the verdict of the same line.
    await db.withOrg(ORG, (tx) => recordOutcomes(tx, ORG, [rank(ids.slipper, "app store fees", "2027-02-28", 5)]));
    await db.withOrg(ORG, (tx) => refreshMemory(tx, ORG, NOW));
    const again = await db.withOrg(ORG, (tx) => listMemory(tx));
    expect(again).toHaveLength(3);
    expect(again.find((m) => m.artifactId === ids.slipper)!.verdict).toBe("early");
  });

  it("reads clicks from search against the organisation's own median", async () => {
    const { db } = await createTestDb();
    const top = await article(db, "Top", "top keyword", "2027-02-20", (id) => [clicks(id, "2027-02-22", 60), clicks(id, "2027-02-23", 30)]);
    await article(db, "Middle", "middle keyword", "2027-02-20", (id) => [clicks(id, "2027-02-22", 20)]);
    await article(db, "Low", "low keyword", "2027-02-20", (id) => [clicks(id, "2027-02-22", 10)]);
    const silent = await article(db, "Silent", "silent keyword", "2027-01-05");
    await db.withOrg(ORG, (tx) => refreshMemory(tx, ORG, NOW));
    const memory = await db.withOrg(ORG, (tx) => listMemory(tx));
    expect(memory.find((m) => m.artifactId === top)).toMatchObject({ verdict: "worked", evidence: "90 clicks from search in 28 days, above your median of 20" });
    expect(memory.find((m) => m.artifactId === silent)).toMatchObject({ verdict: "flopped", evidence: "no clicks from search in the last 28 days" });
    expect(memory.filter((m) => m.verdict === "early").map((m) => m.subject).sort()).toEqual(["Low", "Middle"]);
  });

  it("belongs to one organisation", async () => {
    const { db } = await createTestDb();
    await seed(db);
    await article(db, "The other organisation's article", "other keyword", "2027-01-10", () => [], OTHER_ORG);
    await db.withOrg(ORG, (tx) => refreshMemory(tx, ORG, NOW));
    await db.withOrg(OTHER_ORG, (tx) => refreshMemory(tx, OTHER_ORG, NOW));
    expect(await db.withOrg(ORG, (tx) => listMemory(tx))).toHaveLength(3);
    const other = await db.withOrg(OTHER_ORG, (tx) => listMemory(tx));
    expect(other.map((m) => m.subject)).toEqual(["The other organisation's article"]);
    await expect(db.withOrg(ORG, (tx) => tx.query(`insert into campaign_memory (org_id, artifact_type, artifact_id, channel, subject, happened_on, verdict) values ($1, 'article', 'x', 'seo', 's', '2027-01-01', 'early')`, [OTHER_ORG]))).rejects.toThrow(/row-level security/);
  });

  it("lists a real post without a verdict, and leaves practice posts out", async () => {
    const { db } = await createTestDb();
    await db.withOrg(ORG, async (tx) => {
      const [b] = await tx.query<{ id: string }>(`insert into linkedin_batches (org_id, tone, wanted, status) values ($1, 'educational', 2, 'completed') returning id`, [ORG]);
      const post = (position: number, via: string) =>
        tx.query<{ id: string }>(
          `insert into linkedin_posts (org_id, batch_id, position, tone, angle, body, original_body, status, posted_via, decided_at, decided_by)
           values ($1, $2, $3, 'educational', $4, 'body', 'body', 'posted', $5, '2027-02-10T10:00:00Z', 'o@acme.test') returning id`,
          [ORG, b.id, position, `Angle ${position}`, via],
        );
      const [real] = await post(1, "api");
      await post(2, "practice");
      // Outcomes record only what really went out.
      await recordOutcomes(tx, ORG, [{ target: { artifactType: "linkedin_post", artifactId: real.id }, metric: "published", day: "2027-02-10", source: "markie", value: 1 }]);
      await refreshMemory(tx, ORG, NOW);
    });
    const memory = await db.withOrg(ORG, (tx) => listMemory(tx));
    expect(memory).toHaveLength(1);
    expect(memory[0]).toMatchObject({ channel: "linkedin", subject: "Angle 1", tone: "educational", verdict: "early", evidence: "Reach and reactions are not collected yet." });
    expect(await db.withOrg(ORG, (tx) => loadPast(tx, "linkedin"))).toBeNull();
  });

  it("gives a writing step what worked and what flopped on its own channel, and nothing when there is neither", async () => {
    const { db } = await createTestDb();
    expect(await db.withOrg(ORG, (tx) => loadPast(tx, "seo"))).toBeNull();
    await seed(db);
    await db.withOrg(ORG, (tx) => refreshMemory(tx, ORG, NOW));
    expect(await db.withOrg(ORG, (tx) => loadPast(tx, "seo"))).toEqual({
      worked: ['How to pick an AI app builder (keyword: ai app builder): "ai app builder" climbed from 14 on 1 Feb → 8 on 20 Feb'],
      flopped: ['App store fees explained (keyword: app store fees): "app store fees" slipped from 6 on 1 Feb → 12 on 20 Feb'],
    });
    expect(await db.withOrg(ORG, (tx) => loadPast(tx, "x"))).toBeNull();
    const brand = await db.withOrg(ORG, (tx) => loadBrand(tx, { channel: "seo" }));
    expect(brand).toMatchObject({ voice: DEFAULT_VOICE, voiceVersion: null, audience: "", positioning: "" });
    expect(brand.past!.worked).toHaveLength(1);
    // Without a channel no memory is read.
    expect((await db.withOrg(ORG, (tx) => loadBrand(tx))).past).toBeNull();
  });
});

describe("the writing steps read the brand", () => {
  const input = { topic: "Writing briefs", keyword: "content brief", competitors: [] };
  async function fixtures() {
    const { payload } = await researchNode(input, { model: createFakeModel(), tools: createStubResearchTools(), maxSteps: 8, remainingCostUsd: 2, prices: PRICES });
    const { brief } = await briefNode(input, payload, { model: createFakeModel() });
    return { payload, brief };
  }
  const brand = {
    voice: "Write like a patient engineer.",
    audience: "Role: Founders",
    past: { worked: ["How to pick an AI app builder (keyword: ai app builder): climbed from 14 to 8"], flopped: [] },
  };

  it("the article writer gets the organisation's guide, the reader and past work, as data", async () => {
    const { payload, brief } = await fixtures();
    const model = createFakeModel();
    const { draft } = await draftNode(input, brief, payload, { model, brand });
    const call = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(call).toContain("Write like a patient engineer.");
    expect(call).not.toContain("No filler intros or sign-offs.");
    expect(call).toContain("<reader>");
    expect(call).toContain("Role: Founders");
    expect(call).toContain("<past_work>");
    expect(call).toContain("climbed from 14 to 8");
    // The grounding rules are still in the instructions, and the gate judges the draft as before.
    expect(call).toContain("GROUNDING RULES");
    expect(call).toContain("rules 1 to 7");
    expect(checkClaims(draft, payload.facts, [input.keyword, ...brief.keywordsToInclude]).failures).toEqual([]);
  });

  it("without a brand the built-in guide is used and nothing else is added", async () => {
    const { payload, brief } = await fixtures();
    const model = createFakeModel();
    await draftNode(input, brief, payload, { model });
    const call = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(call).toContain("No filler intros or sign-offs.");
    expect(call).not.toContain("<reader>");
    expect(call).not.toContain("<past_work>");
  });

  it("an ungrounded draft is still caught when the brand is given", async () => {
    const { payload, brief } = await fixtures();
    const { draft } = await draftNode(input, brief, payload, { model: createFakeModel({ draftMode: "fabricated" }), brand });
    expect(checkClaims(draft, payload.facts, [input.keyword, ...brief.keywordsToInclude]).failures.length).toBeGreaterThan(0);
  });

  it("the brand-voice check judges against the organisation's guide", async () => {
    const { payload, brief } = await fixtures();
    const { draft } = await draftNode(input, brief, payload, { model: createFakeModel() });
    const model = createFakeModel();
    await checksNode(input, draft, brief, { model, voice: brand.voice });
    const call = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(call).toContain("Write like a patient engineer.");
    expect(call).not.toContain("No filler intros or sign-offs.");
  });
});
