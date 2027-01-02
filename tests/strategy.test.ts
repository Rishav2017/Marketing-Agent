import { describe, expect, it } from "vitest";
import { PRIORITY_SAME_KEYWORD, PRIORITY_SHARED_WORD } from "@/src/brain/outcomes";
import { dismissProposal, listProposals, runBrain, type Proposal } from "@/src/brain/proposals";
import { RULES } from "@/src/brain/rules";
import { CHANNEL_OF_CAPABILITY, GOAL_RULES, place, PRIORITY_MAX, STRATEGY_BOOST_MAX, strategyBoost } from "@/src/brain/strategy";
import { capabilities } from "@/src/capabilities";
import type { Db } from "@/src/db/client";
import { CHANNELS, GOALS, loadStrategy, saveStrategy, StrategyInput, type Goal, type Split, type Strategy } from "@/src/strategy/strategy";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const NOW = new Date("2027-01-20T12:00:00Z");
const EVEN: Split = { seo: 30, reddit: 20, linkedin: 20, facebook: 10, x: 10, ads: 10 };
const input = (over: Partial<StrategyInput> = {}): StrategyInput => ({
  goal: "search_traffic",
  target: "1,000 visitors a month by June",
  split: EVEN,
  audienceRole: "Founders",
  audienceCompany: "Startups",
  audienceProblem: "No developer",
  positioning: "The fastest way to a first app.",
  ...over,
});
const save = (db: Db, over: Partial<StrategyInput> = {}, orgId = ORG) => db.withOrg(orgId, (tx) => saveStrategy(tx, orgId, input(over), "owner@acme.test"));
const strategy = (over: Partial<Strategy> = {}): Strategy => ({ ...input(), version: 3, brandVoiceRef: null, savedBy: "o", savedAt: NOW, ...over });
const pass = (db: Db, orgId = ORG) =>
  db.withOrg(orgId, async (tx) => {
    await runBrain(tx, orgId, capabilities, { now: NOW, freshScans: true });
    return listProposals(tx);
  });
const open = (ps: Proposal[], rule?: string) => ps.filter((p) => p.status === "proposed" && (!rule || p.rule === rule));

/** A published article five days old (LinkedIn post + Reddit scan suggestions) and two keywords on page two (article suggestions). */
async function seed(db: Db, orgId = ORG) {
  await db.withOrg(orgId, async (tx) => {
    await tx.query(`insert into runs (org_id, topic, keyword, status, updated_at, created_at) values ($1, 'How to pick an AI app builder', 'ai app builder', 'published', '2027-01-15T10:00:00Z', '2027-01-15T10:00:00Z')`, [orgId]);
    const [c] = await tx.query<{ id: string }>(`insert into position_checks (org_id, status, created_at, completed_at) values ($1, 'completed', '2027-01-19T08:00:00Z', '2027-01-19T08:00:00Z') returning id`, [orgId]);
    for (const [keyword, position] of [["invoice templates", 15], ["crm tools", 17]] as const) {
      const [k] = await tx.query<{ id: string }>(`insert into tracked_keywords (org_id, domain, keyword) values ($1, 'acme.com', $2) returning id`, [orgId, keyword]);
      await tx.query(`insert into keyword_positions (org_id, check_id, keyword_id, position, url, checked_at) values ($1, $2, $3, $4, null, '2027-01-19T08:00:00Z')`, [orgId, c.id, k.id, position]);
    }
  });
}
const SEO = "striking-distance-article";
const LI = "article-linkedin-post";
const REDDIT = "article-reddit-scan";

describe("the strategy record", () => {
  it("is versioned: each save adds a version and the newest is current", async () => {
    const { db } = await createTestDb();
    expect(await db.withOrg(ORG, (tx) => loadStrategy(tx))).toBeNull();
    expect(await save(db)).toBe(1);
    expect(await save(db, { goal: "community", target: "  Be known\nin r/nocode  " })).toBe(2);
    const current = (await db.withOrg(ORG, (tx) => loadStrategy(tx)))!;
    expect(current).toMatchObject({ version: 2, goal: "community", target: "Be known in r/nocode", split: EVEN, savedBy: "owner@acme.test", brandVoiceRef: null, positioning: "The fastest way to a first app." });
    const versions = await db.withOrg(ORG, (tx) => tx.query<{ version: number; goal: string }>(`select version, goal from strategies order by version`));
    expect(versions).toEqual([{ version: 1, goal: "search_traffic" }, { version: 2, goal: "community" }]);
    // A saved version cannot be changed or removed by the application.
    await expect(db.withOrg(ORG, (tx) => tx.query(`update strategies set goal = 'signups'`))).rejects.toThrow(/permission denied/);
    await expect(db.withOrg(ORG, (tx) => tx.query(`delete from strategies`))).rejects.toThrow(/permission denied/);
  });

  it("refuses shares that do not add up to 100, and an unknown goal", () => {
    expect(StrategyInput.safeParse(input()).success).toBe(true);
    expect(StrategyInput.safeParse(input({ split: { ...EVEN, seo: 31 } })).success).toBe(false);
    expect(StrategyInput.safeParse(input({ split: { ...EVEN, seo: 29.5, reddit: 20.5 } })).success).toBe(false);
    expect(StrategyInput.safeParse(input({ split: { ...EVEN, seo: -10, reddit: 60 } })).success).toBe(false);
    expect(StrategyInput.safeParse(input({ goal: "world_domination" as Goal })).success).toBe(false);
    expect(StrategyInput.safeParse(input({ target: "x".repeat(201) })).success).toBe(false);
    expect(StrategyInput.safeParse(input({ split: { seo: 100, reddit: 0, linkedin: 0, facebook: 0, x: 0, ads: 0 } })).success).toBe(true);
  });

  it("is one organisation's own", async () => {
    const { db } = await createTestDb();
    await save(db);
    expect(await db.withOrg(OTHER_ORG, (tx) => loadStrategy(tx))).toBeNull();
    expect(await save(db, { goal: "signups" }, OTHER_ORG)).toBe(1);
    expect((await db.withOrg(ORG, (tx) => loadStrategy(tx)))!.goal).toBe("search_traffic");
  });
});

describe("the tables that place a suggestion", () => {
  it("every capability has a channel, by the work it does", () => {
    for (const c of capabilities) expect(CHANNELS, c.id).toContain(CHANNEL_OF_CAPABILITY[c.id]);
    expect(Object.keys(CHANNEL_OF_CAPABILITY).sort()).toEqual(capabilities.map((c) => c.id).sort());
    // A rule is placed by what it proposes, not by what triggered it.
    const channelOf = (id: string) => CHANNEL_OF_CAPABILITY[RULES.find((r) => r.id === id)!.capability];
    expect(RULES.find((r) => r.id === REDDIT)!.reads).toBe("article");
    expect(channelOf(REDDIT)).toBe("reddit");
    expect(channelOf(LI)).toBe("linkedin");
    expect(channelOf("clicks-x-post")).toBe("x");
    expect(channelOf("reddit-question-article")).toBe("seo");
  });

  it("the goal table names only real rules, and every rule serves at least one goal", () => {
    // The climber is SEO content work: it serves search traffic and signups, not thought leadership.
    expect(GOAL_RULES.thought_leadership).not.toContain("climber-supporting-article");
    expect(GOAL_RULES.search_traffic).toContain("climber-supporting-article");
    const ids = RULES.map((r) => r.id);
    expect(Object.keys(GOAL_RULES).sort()).toEqual(Object.keys(GOALS).sort());
    for (const [goal, rules] of Object.entries(GOAL_RULES)) for (const id of rules) expect(ids, `${goal}: ${id}`).toContain(id);
    for (const id of ids) expect(Object.values(GOAL_RULES).some((rules) => rules.includes(id)), id).toBe(true);
  });

  it("keeps the strategy boost small, bounded and below any outcome boost, and the sum within the column's limit", () => {
    expect([0, 1, 19, 20, 39, 40, 100].map(strategyBoost)).toEqual([0, 0, 0, 4, 4, 8, 8]);
    expect(STRATEGY_BOOST_MAX).toBeLessThan(PRIORITY_SHARED_WORD);
    expect(Math.max(...Array.from({ length: 101 }, (_, share) => strategyBoost(share)))).toBe(STRATEGY_BOOST_MAX);
    expect(PRIORITY_MAX).toBe(PRIORITY_SAME_KEYWORD + STRATEGY_BOOST_MAX);
    expect(PRIORITY_MAX).toBeLessThanOrEqual(100);
    // Even an impossible outcome value cannot fail the insert.
    const all = strategy({ split: { seo: 100, reddit: 0, linkedin: 0, facebook: 0, x: 0, ads: 0 } });
    expect(place({ id: SEO, capability: "seo-article" }, all, { priority: 99, reason: "r" })).toMatchObject({ priority: 100 });
  });

  it("goal is a tier, not a number; the reason names each contribution", () => {
    const rule = { id: SEO, capability: "seo-article" };
    const outcome = { priority: PRIORITY_SHARED_WORD, reason: "Moved up: shares “builder” with “ai app builder”, which is climbing for you (14 on 5 Jan → 8 on 19 Jan)." };
    const none = { priority: 0, reason: null };
    // No strategy: exactly the outcome ordering.
    expect(place(rule, null, outcome)).toEqual({ suppressed: false, tier: 0, priority: PRIORITY_SHARED_WORD, reason: outcome.reason, strategyVersion: null });
    expect(place(rule, null, none)).toEqual({ suppressed: false, tier: 0, priority: 0, reason: null, strategyVersion: null });
    // On goal, 40% channel, with an outcome boost: all three are named.
    const s = strategy({ split: { seo: 40, reddit: 20, linkedin: 20, facebook: 10, x: 10, ads: 0 } });
    expect(place(rule, s, outcome)).toEqual({
      suppressed: false,
      tier: 1,
      priority: PRIORITY_SHARED_WORD + 8,
      reason:
        "Moved up: shares “builder” with “ai app builder”, which is climbing for you (14 on 5 Jan → 8 on 19 Jan) (+10). Strategy v3: SEO has 40% of the plan (+8). Listed first because it serves the goal “More visitors from search” (strategy v3).",
      strategyVersion: 3,
    });
    // Off goal: tier 0, and its priority has no goal term in it.
    expect(place({ id: LI, capability: "linkedin-posts" }, s, none)).toEqual({ suppressed: false, tier: 0, priority: 4, reason: "Strategy v3: LinkedIn has 20% of the plan (+4).", strategyVersion: 3 });
    // A small share, off goal: nothing to say.
    expect(place({ id: "clicks-x-post", capability: "x-posts" }, s, none)).toEqual({ suppressed: false, tier: 0, priority: 0, reason: null, strategyVersion: 3 });
    // No share: suppressed, whatever the outcome says.
    expect(place({ id: "x", capability: "ads-plan" }, s, outcome)).toEqual({ suppressed: true });
    // Precedence on purpose: a climbing off-goal suggestion has the higher priority but the lower tier.
    const community = strategy({ goal: "community" });
    const offGoalClimber = place(rule, community, { priority: PRIORITY_SAME_KEYWORD, reason: "Moved up: “x” is climbing for you (14 on 5 Jan → 8 on 19 Jan)." });
    const onGoalPlain = place({ id: REDDIT, capability: "reddit-threads" }, community, none);
    expect(offGoalClimber).toMatchObject({ suppressed: false, tier: 0, priority: PRIORITY_SAME_KEYWORD + 4 });
    expect(onGoalPlain).toMatchObject({ suppressed: false, tier: 1, priority: 4 });
    // Evidence beats the plan: an outcome boost on a small channel outranks the largest plan boost alone.
    const small = place(rule, strategy({ split: { seo: 10, reddit: 50, linkedin: 20, facebook: 10, x: 10, ads: 0 } }), outcome);
    const big = place(rule, s, none);
    expect(small.suppressed === false && big.suppressed === false && small.priority > big.priority).toBe(true);
  });
});

describe("the brain under a strategy", () => {
  it("with no strategy behaves exactly as before", async () => {
    const { db } = await createTestDb();
    await seed(db);
    const all = open(await pass(db));
    expect(all.length).toBeGreaterThanOrEqual(4);
    expect(all.every((p) => p.tier === 0 && p.priority === 0 && p.priorityReason === null && p.strategyVersion === null)).toBe(true);
  });

  it("lists on-goal suggestions first, then by priority, and records the strategy version", async () => {
    const { db } = await createTestDb();
    await seed(db);
    // LinkedIn has by far the largest share, but the goal is search traffic.
    await save(db, { goal: "search_traffic", split: { seo: 10, reddit: 10, linkedin: 60, facebook: 10, x: 5, ads: 5 } });
    const all = open(await pass(db));
    const seo = all.filter((p) => p.rule === SEO);
    const linkedin = all.find((p) => p.rule === LI)!;
    expect(seo).toHaveLength(2);
    expect(seo.every((p) => p.tier === 1 && p.priority === 0 && p.strategyVersion === 1)).toBe(true);
    expect(seo[0].priorityReason).toBe("Listed first because it serves the goal “More visitors from search” (strategy v1).");
    expect(linkedin).toMatchObject({ tier: 0, priority: 8, priorityReason: "Strategy v1: LinkedIn has 60% of the plan (+8).", strategyVersion: 1 });
    // The tier wins over the number: both on-goal article suggestions come before the boosted LinkedIn one.
    const order = all.map((p) => p.id);
    for (const p of seo) expect(order.indexOf(p.id)).toBeLessThan(order.indexOf(linkedin.id));
    // Within the lower tier, the boosted one comes before an unboosted one.
    const reddit = all.find((p) => p.rule === REDDIT)!;
    expect(reddit).toMatchObject({ tier: 0, priority: 0 });
    expect(order.indexOf(linkedin.id)).toBeLessThan(order.indexOf(reddit.id));
  });

  it("a channel with no share proposes nothing, its open suggestions are withdrawn, and they return with the share", async () => {
    const { db } = await createTestDb();
    await seed(db);
    const before = open(await pass(db));
    const redditId = before.find((p) => p.rule === REDDIT)!.id;
    expect(before.some((p) => p.rule === LI)).toBe(true);

    // The Reddit scan is triggered by an article (SEO's result) but is Reddit work: Reddit's 0% stops it.
    await save(db, { split: { seo: 60, reddit: 0, linkedin: 0, facebook: 20, x: 10, ads: 10 } });
    const after = await pass(db);
    expect(open(after, REDDIT)).toEqual([]);
    expect(open(after, LI)).toEqual([]);
    expect(open(after, SEO)).toHaveLength(2);
    // Withdrawn, not deleted, so it is not listed and can come back.
    const [row] = await db.withOrg(ORG, (tx) => tx.query<{ status: string }>(`select status from brain_proposals where id = $1`, [redditId]));
    expect(row.status).toBe("withdrawn");

    await save(db, { split: { seo: 60, reddit: 20, linkedin: 0, facebook: 0, x: 10, ads: 10 } });
    const back = await pass(db);
    expect(open(back, REDDIT).map((p) => p.id)).toEqual([redditId]);
    expect(open(back, LI)).toEqual([]);
  });

  it("never touches a suggestion a person already decided", async () => {
    const { db } = await createTestDb();
    await seed(db);
    const [first] = open(await pass(db), REDDIT);
    expect(await dismissProposal(db, ORG, first.id, "owner@acme.test")).toBe(true);
    await save(db, { goal: "community", split: { seo: 0, reddit: 100, linkedin: 0, facebook: 0, x: 0, ads: 0 } });
    const all = await pass(db);
    const kept = all.find((p) => p.id === first.id)!;
    expect(kept).toMatchObject({ status: "dismissed", tier: 0, priority: 0, priorityReason: null, strategyVersion: null });
    // And everything on a channel now at 0% is gone from the open list.
    expect(open(all).filter((p) => CHANNEL_OF_CAPABILITY[p.capability] !== "reddit")).toEqual([]);
  });

  it("leaves a suggestion made in the chat alone, even on a channel with no share", async () => {
    const { db } = await createTestDb();
    await seed(db);
    await db.withOrg(ORG, (tx) =>
      tx.query(`insert into brain_proposals (org_id, rule, key, capability, title, reason, input) values ($1, 'chat', 'asked', 'reddit-threads', 'Scan Reddit', 'You asked for it.', '{}')`, [ORG]),
    );
    await save(db, { split: { seo: 100, reddit: 0, linkedin: 0, facebook: 0, x: 0, ads: 0 } });
    const all = open(await pass(db));
    expect(all.filter((p) => p.capability === "reddit-threads").map((p) => p.rule)).toEqual(["chat"]);
    expect(all.find((p) => p.rule === "chat")).toMatchObject({ tier: 0, priority: 0, priorityReason: null, strategyVersion: null });
  });

  it("reorders open suggestions when the strategy changes, and one organisation's strategy does not reach another", async () => {
    const { db } = await createTestDb();
    await seed(db);
    await seed(db, OTHER_ORG);
    await save(db, { goal: "search_traffic" });
    expect(open(await pass(db), SEO).every((p) => p.tier === 1)).toBe(true);
    await save(db, { goal: "thought_leadership" });
    const changed = open(await pass(db));
    expect(changed.filter((p) => p.rule === SEO).every((p) => p.tier === 0 && p.strategyVersion === 2)).toBe(true);
    expect(changed[0]).toMatchObject({ rule: LI, tier: 1, strategyVersion: 2 });
    // The other organisation has no strategy: nothing of this one's applies.
    expect(open(await pass(db, OTHER_ORG)).every((p) => p.tier === 0 && p.priority === 0 && p.strategyVersion === null)).toBe(true);
  });
});
