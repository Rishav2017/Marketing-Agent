import { describe, expect, it } from "vitest";
import { commonWords, loadOutcomeSignals, priorityOf, PRIORITY_SAME_KEYWORD, PRIORITY_SHARED_WORD, sharedTokens, type OutcomeSignals } from "@/src/brain/outcomes";
import { dismissProposal, listProposals, runBrain, type Proposal } from "@/src/brain/proposals";
import { RULES, type Rule } from "@/src/brain/rules";
import { capabilities } from "@/src/capabilities";
import type { Db } from "@/src/db/client";
import { recordOutcomes } from "@/src/outcomes/store";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const NOW = new Date("2027-01-20T12:00:00Z");
const CTX = { now: NOW, freshScans: true };
const HEAD = "ai app builder";
const URL_A = "https://acme.com/blog/ai-app-builder";

/** A published article at an address. `at` is when it was published (and last changed). */
async function article(db: Db, opts: { keyword?: string; topic?: string; url?: string; at?: string; orgId?: string } = {}) {
  const orgId = opts.orgId ?? ORG;
  const at = opts.at ?? "2026-12-01T10:00:00Z";
  return db.withOrg(orgId, async (tx) => {
    const [run] = await tx.query<{ id: string }>(
      `insert into runs (org_id, topic, keyword, status, updated_at, created_at) values ($1, $2, $3, 'published', $4, $4) returning id`,
      [orgId, opts.topic ?? "How to pick an AI app builder", opts.keyword ?? HEAD, at],
    );
    const [o] = await tx.query<{ id: string }>(`insert into outbox (org_id, run_id, kind, idempotency_key, payload) values ($1, $2, 'cms.publish', $3, '{}') returning id`, [orgId, run.id, `k-${run.id}`]);
    await tx.query(`insert into publications (org_id, run_id, outbox_id, external_id, url, published_at) values ($1, $2, $3, 'ext', $4, $5)`, [orgId, run.id, o.id, opts.url ?? URL_A, at]);
    return run.id;
  });
}
/** One completed position check: keyword -> [position, address that ranked]. */
async function check(db: Db, at: string, found: Record<string, [number | null, string | null]>, orgId = ORG) {
  await db.withOrg(orgId, async (tx) => {
    const [c] = await tx.query<{ id: string }>(`insert into position_checks (org_id, status, created_at, completed_at) values ($1, 'completed', $2, $2) returning id`, [orgId, at]);
    for (const [keyword, [position, url]] of Object.entries(found)) {
      const [k] = await tx.query<{ id: string }>(
        `insert into tracked_keywords (org_id, domain, keyword) values ($1, 'acme.com', $2) on conflict (org_id, domain, keyword) do update set keyword = excluded.keyword returning id`,
        [orgId, keyword],
      );
      await tx.query(`insert into keyword_positions (org_id, check_id, keyword_id, position, url, checked_at) values ($1, $2, $3, $4, $5, $6)`, [orgId, c.id, k.id, position, url, at]);
    }
  });
}
const pass = (db: Db, orgId = ORG, rules: readonly Rule[] = RULES) =>
  db.withOrg(orgId, async (tx) => {
    await runBrain(tx, orgId, capabilities, CTX, rules);
    return listProposals(tx);
  });
const open = (ps: Proposal[], rule: string) => ps.filter((p) => p.rule === rule && p.status === "proposed");
const CLIMB = "climber-supporting-article";

/** The usual case: the article went from 14 to 8 over two weeks, and two related keywords are tracked. */
async function climbing(db: Db, first = 14, latest = 8, firstAt = "2027-01-05T08:00:00Z") {
  const runId = await article(db);
  await check(db, firstAt, { [HEAD]: [first, URL_A] });
  await check(db, "2027-01-19T08:00:00Z", {
    [HEAD]: [latest, URL_A],
    "ai app builder pricing": [null, null],
    "app builder for startups": [15, "https://acme.com/startups"],
    "invoice templates": [16, "https://acme.com/invoices"],
  });
  return runId;
}

describe("signals", () => {
  it("compares keywords by their words and orders by this organisation's own climbs", () => {
    const none = new Set<string>();
    expect(sharedTokens("best ai app builder", "App Builder for startups", none)).toEqual(["app", "builder"]);
    expect(sharedTokens("ai app builder", "app builder for startups", new Set(["app"]))).toEqual(["builder"]);
    expect(sharedTokens("to do", "to be", none)).toEqual([]);
    // Filler never relates two keywords, even with no common words known (a short keyword list).
    expect(sharedTokens("best crm with free trial", "best invoice tool for your team", none)).toEqual([]);
    expect(sharedTokens("how to price your app", "how to name your app", none)).toEqual(["app"]);
    const signals: OutcomeSignals = {
      trends: [
        { runId: "r1", keyword: HEAD, first: 14, firstDay: "2027-01-05", latest: 8, latestDay: "2027-01-19", gained: 6 },
        { runId: "r2", keyword: "invoice maker", first: 20, firstDay: "2027-01-05", latest: 19, latestDay: "2027-01-19", gained: 1 },
        { runId: "r3", keyword: "crm tools", first: 5, firstDay: "2027-01-05", latest: 12, latestDay: "2027-01-19", gained: -7 },
      ],
      clicks: new Map(),
      medianClicks: null,
      commonWords: none,
    };
    expect(priorityOf("AI App Builder", signals)).toEqual({ priority: PRIORITY_SAME_KEYWORD, reason: "Moved up: “ai app builder” is climbing for you (14 on 5 Jan → 8 on 19 Jan)." });
    expect(priorityOf("app builder for startups", signals)).toEqual({
      priority: PRIORITY_SHARED_WORD,
      reason: "Moved up: shares “app” with “ai app builder”, which is climbing for you (14 on 5 Jan → 8 on 19 Jan).",
    });
    // A small move and a slip raise nothing.
    expect(priorityOf("invoice maker templates", signals)).toEqual({ priority: 0, reason: null });
    expect(priorityOf("crm tools", signals)).toEqual({ priority: 0, reason: null });
    // "app" is in most of this organisation's keywords: sharing only that word raises nothing.
    const busy = { ...signals, commonWords: new Set(["app"]) };
    expect(priorityOf("app icon maker", busy)).toEqual({ priority: 0, reason: null });
    expect(priorityOf("app builder for startups", busy).reason).toContain("shares “builder”");
    // A short list has no common words yet: sharing only "best" still raises nothing.
    expect(priorityOf("best invoice templates", { ...signals, trends: [{ ...signals.trends[0], keyword: "best ai app builder" }] })).toEqual({ priority: 0, reason: null });
    // The same keyword climbing still counts, common words or not.
    expect(priorityOf(HEAD, { ...signals, commonWords: new Set(["app", "builder"]) }).priority).toBe(PRIORITY_SAME_KEYWORD);
  });

  it("finds an organisation's common words from its own tracked keywords", () => {
    // "app" is in 6 of 8 (more than half); "builder" is in 2 of 8.
    const list = ["ai app builder", "app icon maker", "mobile app cost", "App Builder for startups", "app store fees", "app name ideas", "invoice templates", "crm tools"];
    expect(commonWords(list)).toEqual(new Set(["app"]));
    // Exactly half is not more than half.
    expect(commonWords(["app one", "app two", "app three", "app four", "crm five", "crm six", "crm seven", "crm eight"])).toEqual(new Set());
    // Too few keywords to say what is common; duplicates count once.
    expect(commonWords(list.slice(0, 7))).toEqual(new Set());
    expect(commonWords([...list.slice(0, 7), "AI app builder "])).toEqual(new Set());
  });
});

describe("a climbing article", () => {
  it("proposes a supporting article on a different tracked keyword, cites the figures, and uses the article as evidence", async () => {
    const { db } = await createTestDb();
    const runId = await climbing(db);
    const all = await pass(db);
    const [p] = open(all, CLIMB);
    expect(open(all, CLIMB)).toHaveLength(1);
    // Never the climbing keyword again, and not one the page-two rule owns.
    expect(p.input).toEqual({ topic: "Ai app builder pricing", keyword: "ai app builder pricing", competitors: [], source: { kind: "supporting_article", runId, keyword: HEAD } });
    expect(p.reason).toContain("position 14 on 5 Jan → 8 on 19 Jan");
    expect(p.reason).toContain("“ai app builder pricing”");
    // The article is the evidence, so depth comes from it. Outcome rows are cited in the reason only.
    expect(p.evidence.map((e) => e.kind)).toEqual(["article", "keyword_position"]);
    expect(p.evidence[0].subject).toBe(HEAD);
    expect(p.capability).toBe("seo-article");
  });

  it("leaves a keyword on page two to the page-two rule and only moves related suggestions up", async () => {
    const { db } = await createTestDb();
    await climbing(db, 18, 12); // climbing, but still on page two
    const all = await pass(db);
    expect(open(all, CLIMB)).toEqual([]);
    const striking = open(all, "striking-distance-article");
    const related = striking.find((p) => p.input.keyword === "app builder for startups")!;
    const unrelated = striking.find((p) => p.input.keyword === "invoice templates")!;
    expect(related.priority).toBe(PRIORITY_SHARED_WORD);
    expect(related.priorityReason).toBe("Moved up: shares “app” with “ai app builder”, which is climbing for you (18 on 5 Jan → 12 on 19 Jan).");
    expect(unrelated).toMatchObject({ priority: 0, priorityReason: null });
    // The list is ordered by it: the related one comes before the unrelated one.
    const order = all.filter((p) => p.status === "proposed").map((p) => p.id);
    expect(order.indexOf(related.id)).toBeLessThan(order.indexOf(unrelated.id));
    expect(order[0]).toBe(related.id);
  });

  it("proposes nothing for a small move, thin evidence, the top three, or when no related keyword is tracked", async () => {
    for (const [first, latest, firstAt] of [
      [10, 8, "2027-01-05T08:00:00Z"], // two places
      [14, 8, "2027-01-15T08:00:00Z"], // readings four days apart
      [9, 3, "2027-01-05T08:00:00Z"], // already in the top three
    ] as const) {
      const { db } = await createTestDb();
      await climbing(db, first, latest, firstAt);
      expect(open(await pass(db), CLIMB), `${first} → ${latest} from ${firstAt}`).toEqual([]);
    }
    // One reading is not a trend.
    const one = await createTestDb();
    await article(one.db);
    await check(one.db, "2027-01-19T08:00:00Z", { [HEAD]: [8, URL_A], "ai app builder pricing": [null, null] });
    expect(open(await pass(one.db), CLIMB)).toEqual([]);
    // A real climb, but nothing related is tracked: no keyword is invented.
    const none = await createTestDb();
    await article(none.db);
    await check(none.db, "2027-01-05T08:00:00Z", { [HEAD]: [14, URL_A] });
    await check(none.db, "2027-01-19T08:00:00Z", { [HEAD]: [8, URL_A], "invoice templates": [40, null] });
    expect(open(await pass(none.db), CLIMB)).toEqual([]);
  }, 60_000);

  it("never acts on a rank that could belong to two articles, or to none", async () => {
    const { db } = await createTestDb();
    await article(db);
    await article(db, { keyword: "ai app maker", topic: "A second article at the same address" });
    await check(db, "2027-01-05T08:00:00Z", { [HEAD]: [14, URL_A], "crm tools": [14, "https://acme.com/crm"] });
    await check(db, "2027-01-19T08:00:00Z", { [HEAD]: [8, URL_A], "crm tools": [8, "https://acme.com/crm"], "ai app builder pricing": [null, null], "crm tools for startups": [15, null] });
    const all = await pass(db);
    expect(open(all, CLIMB)).toEqual([]);
    expect(all.every((p) => p.priority === 0 && p.priorityReason === null)).toBe(true);
    expect((await db.withOrg(ORG, (tx) => loadOutcomeSignals(tx, NOW))).trends).toEqual([]);
  });

  it("stops at the depth limit: an article that came from the brain's own chain proposes no further article", async () => {
    const { db } = await createTestDb();
    const runId = await climbing(db);
    // The climbing article was itself started from a proposal one step into a chain.
    await db.withOrg(ORG, (tx) =>
      tx.query(
        `insert into brain_proposals (org_id, rule, key, capability, title, reason, input, depth, status, started_entity_id)
         values ($1, 'striking-distance-article', 'earlier', 'seo-article', 't', 'r', '{}', 1, 'started', $2)`,
        [ORG, runId],
      ),
    );
    expect(open(await pass(db), CLIMB)).toEqual([]);
    // The same climb from an article nobody chained to does propose.
    const fresh = await createTestDb();
    await climbing(fresh.db);
    expect(open(await pass(fresh.db), CLIMB)).toHaveLength(1);
  });

  it("keeps an open proposal's cited figures current, withdraws it when the climb is gone, and never touches a decided one", async () => {
    const { db } = await createTestDb();
    await climbing(db);
    const [first] = open(await pass(db), CLIMB);
    // Tracked keywords are checked together: the related ones are in each later check too.
    const later = (rank: number) => ({ [HEAD]: [rank, URL_A] as [number, string], "ai app builder pricing": [null, null] as [null, null] });

    await check(db, "2027-01-20T08:00:00Z", later(6));
    const [moved] = open(await pass(db), CLIMB);
    expect(moved.id).toBe(first.id);
    expect(moved.reason).toContain("position 14 on 5 Jan → 6 on 20 Jan");

    // Back where it started: the condition no longer holds, so the suggestion goes.
    await check(db, "2027-01-20T10:00:00Z", later(14));
    expect(open(await pass(db), CLIMB)).toEqual([]);
    // And returns with the evidence.
    await check(db, "2027-01-20T11:00:00Z", later(7));
    const [back] = open(await pass(db), CLIMB);
    expect(back.id).toBe(first.id);

    expect(await dismissProposal(db, ORG, back.id, "tester@acme.test")).toBe(true);
    await check(db, "2027-01-20T11:30:00Z", later(5));
    const after = (await pass(db)).filter((p) => p.rule === CLIMB);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: first.id, status: "dismissed", reason: back.reason });
  });
});

describe("the organisation's common words", () => {
  it("do not relate keywords: a word in most tracked keywords neither picks the supporting keyword nor moves suggestions up", async () => {
    const { db } = await createTestDb();
    await article(db);
    await check(db, "2027-01-05T08:00:00Z", { [HEAD]: [14, URL_A] });
    // "app" is in 7 of 9 tracked keywords. "builder" is in 2.
    await check(db, "2027-01-19T08:00:00Z", {
      [HEAD]: [8, URL_A],
      "app icon maker": [null, null],
      "mobile app cost": [30, null],
      "app store screenshots": [15, "https://acme.com/screens"],
      "no code app builder": [null, null],
      "invoice templates": [16, "https://acme.com/invoices"],
      "app name ideas": [null, null],
      "app launch checklist": [60, null],
      "crm tools": [70, null],
    });
    expect((await db.withOrg(ORG, (tx) => loadOutcomeSignals(tx, NOW))).commonWords).toEqual(new Set(["app"]));
    const all = await pass(db);
    // The supporting keyword shares "builder", not merely "app".
    const [p] = open(all, CLIMB);
    expect(p.input.keyword).toBe("no code app builder");
    // A page-two suggestion that shares only "app" is not moved up.
    const screens = open(all, "striking-distance-article").find((s) => s.input.keyword === "app store screenshots")!;
    expect(screens).toMatchObject({ priority: 0, priorityReason: null });
  });
});

describe("one keyword, one article suggestion", () => {
  it("lets the earlier rule keep a keyword two rules both propose", async () => {
    const { db } = await createTestDb();
    const rule = (id: string, keywords: string[]): Rule => ({
      id,
      reads: "article",
      capability: "seo-article",
      propose: () => keywords.map((keyword) => ({ key: keyword, title: id, reason: "r", input: { topic: "A topic", keyword, competitors: [] }, editable: [], evidence: [] })),
    });
    const rules = [rule("first", ["shared keyword", "only first"]), rule("second", ["Shared Keyword ", "only second"])];
    const all = await pass(db, ORG, rules);
    expect(all.map((p) => [p.rule, p.input.keyword]).sort()).toEqual([["first", "only first"], ["first", "shared keyword"], ["second", "only second"]]);
    // If the earlier rule stops proposing it, the later one may.
    const next = await pass(db, ORG, [rule("first", ["only first"]), rules[1]]);
    expect(open(next, "second").map((p) => p.input.keyword).sort()).toEqual(["Shared Keyword ", "only second"]);
  });

  it("holds across the real rules: no keyword is open under two article rules", async () => {
    const { db } = await createTestDb();
    await climbing(db);
    const keywords = (await pass(db)).filter((p) => p.capability === "seo-article" && p.status === "proposed").map((p) => String(p.input.keyword).toLowerCase());
    expect(keywords.length).toBeGreaterThan(1);
    expect(new Set(keywords).size).toBe(keywords.length);
    expect(keywords).not.toContain(HEAD);
  });
});

describe("articles that earn clicks", () => {
  const LI = "clicks-linkedin-post";
  const X = "clicks-x-post";
  async function three(db: Db, clicks = [50, 10, 5], at = "2026-12-01T10:00:00Z") {
    const ids: string[] = [];
    for (const [i, n] of clicks.entries()) {
      const id = await article(db, { keyword: `keyword ${i}`, topic: `Article number ${i}`, url: `https://acme.com/blog/${i}`, at });
      ids.push(id);
      await db.withOrg(ORG, (tx) =>
        recordOutcomes(tx, ORG, [
          { target: { artifactType: "article", artifactId: id }, metric: "search_clicks", day: "2027-01-10", source: "search_console", value: n - 1 },
          { target: { artifactType: "article", artifactId: id }, metric: "search_clicks", day: "2027-01-11", source: "search_console", value: 1 },
          // Older than the window: not counted.
          { target: { artifactType: "article", artifactId: id }, metric: "search_clicks", day: "2026-11-01", source: "search_console", value: 999 },
        ]),
      );
    }
    return ids;
  }
  const post = (db: Db, table: "linkedin" | "x", topic: string, at: string) =>
    db.withOrg(ORG, async (tx) => {
      const [b] = await tx.query<{ id: string }>(`insert into ${table}_batches (org_id, tone, wanted, topic, created_at) values ($1, 'casual', 1, $2, $3) returning id`, [ORG, topic, at]);
      await tx.query(`insert into ${table}_posts (org_id, batch_id, position, tone, angle, body, original_body, created_at) values ($1, $2, 1, 'casual', 'a', 'b', 'b', $3)`, [ORG, b.id, at]);
    });

  it("suggests posts for the article above the organisation's own median, citing clicks and median", async () => {
    const { db } = await createTestDb();
    await three(db);
    const all = await pass(db);
    for (const [rule, capability, network] of [[LI, "linkedin-posts", "LinkedIn"], [X, "x-posts", "X"]] as const) {
      const found = open(all, rule);
      expect(found).toHaveLength(1);
      expect(found[0].capability).toBe(capability);
      expect(found[0].input).toMatchObject({ count: 1, topic: "Article number 0" });
      expect(found[0].reason).toBe(`“Article number 0” had 50 clicks from search in the last 28 days; the median for your articles is 10. There has been no ${network} post about it in the last 28 days. You post it yourself.`);
      expect(found[0].evidence.map((e) => e.kind)).toEqual(["article"]);
    }
  });

  it("needs three articles with data, and skips a network that had a post on the topic in the last 28 days", async () => {
    const two = await createTestDb();
    await three(two.db, [50, 5]);
    const few = await pass(two.db);
    expect([...open(few, LI), ...open(few, X)]).toEqual([]);

    const { db } = await createTestDb();
    await three(db);
    await post(db, "linkedin", "article number 0", "2027-01-10T09:00:00Z"); // ten days ago
    await post(db, "x", "Article number 0", "2026-12-01T09:00:00Z"); // fifty days ago
    const all = await pass(db);
    expect(open(all, LI)).toEqual([]);
    expect(open(all, X)).toHaveLength(1);
  }, 60_000);

  it("leaves a newly published article's LinkedIn suggestion to the existing rule", async () => {
    const { db } = await createTestDb();
    await three(db, [50, 10, 5], "2027-01-15T10:00:00Z"); // five days old
    const all = await pass(db);
    expect(open(all, LI)).toEqual([]);
    expect(open(all, "article-linkedin-post").length).toBeGreaterThan(0);
    expect(open(all, X)).toHaveLength(1);
  });
});

describe("limits that outcomes do not change", () => {
  it("a slip is reported to the Outcomes screen and proposes nothing", async () => {
    const { db } = await createTestDb();
    const runId = await climbing(db, 5, 12);
    const all = await pass(db);
    expect(open(all, CLIMB)).toEqual([]);
    expect(all.every((p) => p.priority === 0)).toBe(true);
    const { trends } = await db.withOrg(ORG, (tx) => loadOutcomeSignals(tx, NOW));
    expect(trends).toEqual([{ runId, keyword: HEAD, first: 5, firstDay: "2027-01-05", latest: 12, latestDay: "2027-01-19", gained: -7 }]);
  });

  it("another organisation's outcomes change nothing here", async () => {
    const { db } = await createTestDb();
    await climbing(db);
    const other = await pass(db, OTHER_ORG);
    expect(other).toEqual([]);
    expect(await db.withOrg(OTHER_ORG, (tx) => loadOutcomeSignals(tx, NOW))).toEqual({ trends: [], clicks: new Map(), medianClicks: null, commonWords: new Set() });
    expect(await db.withOrg(OTHER_ORG, (tx) => tx.query(`select 1 from outcomes`))).toEqual([]);
  });
});
