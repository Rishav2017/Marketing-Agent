import { describe, expect, it } from "vitest";
import { articleInProgress } from "@/src/article-duplicates";
import { loadBoard, refreshBoard } from "@/src/brain/board";
import { approveProposal, dismissProposal, listProposals, MAX_DEPTH, MAX_OPEN_PER_RULE, runBrain } from "@/src/brain/proposals";
import { isUtilityPage, keywordOf, RULES } from "@/src/brain/rules";
import { capabilities } from "@/src/capabilities";
import { redditThreads } from "@/src/capabilities/reddit-threads";
import { seoArticle } from "@/src/capabilities/seo-article";
import { seoAudit } from "@/src/capabilities/seo-audit";
import { validateCapability, type Capability } from "@/src/capability";
import type { Db } from "@/src/db/client";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const PAGE = "https://rapidnative.com/tools/figma-to-code";
const NOW = new Date("2027-01-10T00:00:00Z");
const CTX = { now: NOW, freshScans: true };

/** The real capabilities, with starting replaced: these tests are about the brain, not the workflows. */
function registry(db: Db, opts: { fail?: Error } = {}) {
  const started: { id: string; capability: string; input: unknown }[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrap = (c: Capability<any>, make: (orgId: string, input: any) => Promise<string>): Capability<any> => ({
    ...c,
    async createAndStart(orgId, input) {
      if (opts.fail) throw opts.fail;
      const id = await make(orgId, input);
      started.push({ id, capability: c.id, input });
      return { id, statusPath: c.statusPath(id) };
    },
  });
  const list = [
    wrap(seoArticle, async (orgId, input) =>
      (
        await db.withOrg(orgId, (tx) =>
          tx.query<{ id: string }>(
            `insert into runs (org_id, topic, keyword, competitors, source) values ($1, $2, $3, '[]'::jsonb, $4::text::jsonb) returning id`,
            [orgId, input.topic, input.keyword, input.source ? JSON.stringify(input.source) : null],
          ),
        )
      )[0].id,
    ),
    wrap(seoAudit, async () => crypto.randomUUID()),
    wrap(redditThreads, async (orgId, input) =>
      (
        await db.withOrg(orgId, (tx) =>
          tx.query<{ id: string }>(`insert into reddit_scans (org_id, kind, searches) values ($1, $2, '[]'::jsonb) returning id`, [orgId, input.kind]),
        )
      )[0].id,
    ),
  ];
  return { list, started };
}

async function seedAudit(db: Db, opts: { orgId?: string; completedAt?: Date; thin?: boolean } = {}) {
  const orgId = opts.orgId ?? ORG;
  return db.withOrg(orgId, async (tx) => {
    const [site] = await tx.query<{ id: string }>(
      `insert into sites (org_id, domain) values ($1, 'rapidnative.com') on conflict do nothing returning id`,
      [orgId],
    );
    const siteId = site?.id ?? (await tx.query<{ id: string }>(`select id from sites where domain = 'rapidnative.com'`))[0].id;
    const [audit] = await tx.query<{ id: string }>(
      `insert into audits (org_id, site_id, max_pages, status, health_score, completed_at) values ($1, $2, 100, 'completed', 71, $3) returning id`,
      [orgId, siteId, (opts.completedAt ?? new Date("2027-01-08T00:00:00Z")).toISOString()],
    );
    if (opts.thin !== false) {
      await tx.query(
        `insert into crawled_pages (org_id, audit_id, url, status_code, data) values ($1, $2, $3, 200, $4::text::jsonb)`,
        [orgId, audit.id, PAGE, JSON.stringify({ title: "Figma to Code Converter | RapidNative" })],
      );
      await tx.query(
        `insert into audit_findings (org_id, audit_id, theme, severity, issue_code, url, detail)
         values ($1, $2, 'on-page', 'warning', 'thin-content', $3, '120 words'),
                ($1, $2, 'on-page', 'warning', 'title-too-long', $3, '80 characters')`,
        [orgId, audit.id, PAGE],
      );
    }
    return audit.id;
  });
}

async function seedThread(
  db: Db,
  id: string,
  score: number,
  title = "What is the best AI app builder?",
  scanId?: string,
  query = "best ai app builder reddit",
) {
  return db.withOrg(ORG, async (tx) => {
    const scan =
      scanId ??
      (await tx.query<{ id: string }>(`insert into reddit_scans (org_id, kind, searches) values ($1, 'ranking', '[]'::jsonb) returning id`, [ORG]))[0].id;
    const [thread] = await tx.query<{ id: string }>(
      `insert into reddit_threads (org_id, external_id, url, subreddit, title, snippet, score, is_opportunity)
       values ($1, $2, $3, 'nocode', $4, '', $5, true) returning id`,
      [ORG, id, `https://www.reddit.com/r/nocode/comments/${id}/x/`, title, score],
    );
    await tx.query(`insert into reddit_findings (org_id, scan_id, thread_id, query, position) values ($1, $2, $3, $4, 2)`, [ORG, scan, thread.id, query]);
    return scan;
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pass = (db: Db, list: readonly Capability<any>[], orgId = ORG, ctx = CTX) =>
  db.withOrg(orgId, async (tx) => {
    await runBrain(tx, orgId, list, ctx);
    return (await listProposals(tx)).filter((p) => p.status === "proposed");
  });

describe("the contract", () => {
  it("accepts a results reporter and refuses one that is not a function", () => {
    expect(validateCapability(seoAudit)).toEqual([]);
    expect(validateCapability({ ...seoAudit, results: "yes" })).toContain("results must be a function");
  });

  it("every rule starts a registered capability with input its schema accepts or a person completes", () => {
    const ids = capabilities.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([seoArticle.id, seoAudit.id, redditThreads.id]));
    for (const rule of RULES) expect(ids).toContain(rule.capability);
  });
});

describe("the results board", () => {
  it("holds what each agent reports, and only this org's", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedAudit(db);
    await seedAudit(db, { orgId: OTHER_ORG });
    await seedThread(db, "abc123", 77);
    await seedThread(db, "weak01", 20);

    const board = await db.withOrg(ORG, async (tx) => {
      await refreshBoard(tx, ORG, list);
      await refreshBoard(tx, ORG, list); // A second pass adds nothing.
      return loadBoard(tx);
    });
    expect(board.map((r) => r.kind).sort()).toEqual(["audit_completed", "audit_finding", "reddit_opportunity"]);
    // Only findings an article can answer are reported, and only threads worth acting on.
    expect(board.find((r) => r.kind === "audit_finding")?.data).toMatchObject({ issueCode: "thin-content", topic: "Figma to Code Converter" });
    expect(board.find((r) => r.kind === "reddit_opportunity")?.score).toBe(77);
    const other = await db.withOrg(OTHER_ORG, (tx) => loadBoard(tx));
    expect(other).toEqual([]);
  });

  it("marks a result gone when the agent stops reporting it", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedAudit(db);
    await db.withOrg(ORG, (tx) => refreshBoard(tx, ORG, list));
    // The site is audited again and the page is no longer thin.
    await seedAudit(db, { completedAt: new Date("2027-01-09T00:00:00Z"), thin: false });
    const board = await db.withOrg(ORG, async (tx) => {
      await refreshBoard(tx, ORG, list);
      return loadBoard(tx);
    });
    expect(board.map((r) => r.kind)).toEqual(["audit_completed"]);
  });

  it("drops a malformed result instead of storing it", async () => {
    const { db } = await createTestDb();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bad: Capability<any> = {
      ...seoAudit,
      results: async () => [
        { kind: "Not Valid", key: "k", entityId: null, subject: "s", summary: "s", score: null, data: {}, at: NOW },
        { kind: "fine_one", key: "k", entityId: null, subject: "a\u0000b", summary: "x".repeat(900), score: null, data: {}, at: NOW },
      ],
    };
    const board = await db.withOrg(ORG, async (tx) => {
      await refreshBoard(tx, ORG, [bad]);
      return loadBoard(tx);
    });
    expect(board).toHaveLength(1);
    expect(board[0].subject).toBe("a b");
    expect(board[0].summary).toHaveLength(300);
  });
});

describe("rules", () => {
  it("a thin page proposes an article, with the source set by the server and the topic for a person to check", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    const auditId = await seedAudit(db);
    const [p] = await pass(db, list);
    expect(p).toMatchObject({ rule: "thin-page-article", capability: "seo-article", depth: 0 });
    expect(p.input).toEqual({
      topic: "Figma to Code Converter",
      keyword: "figma to code converter",
      competitors: [],
      source: { kind: "audit_finding", auditId, issueCode: "thin-content", url: PAGE },
    });
    expect(p.editable.map((f) => [f.name, f.fromWeb])).toEqual([
      ["topic", true],
      ["keyword", true],
    ]);
  });

  it("does not propose an article for a page that is short on purpose", () => {
    for (const [url, title] of [
      ["https://rapidnative.com/contact", "Contact Us"],
      ["https://rapidnative.com/contact-us/", ""],
      ["https://rapidnative.com/report-a-bug", "Report a Bug"],
      ["https://rapidnative.com/legal/privacy-policy", "Privacy"],
      ["https://rapidnative.com/login", "Welcome back"],
      ["https://rapidnative.com/help/x", "Terms of Service"],
    ]) {
      expect(isUtilityPage(url, title), url).toBe(true);
    }
    for (const [url, title] of [
      [PAGE, "Figma to Code Converter"],
      ["https://rapidnative.com/blog/contact-forms-in-react-native", "Contact forms in React Native"],
      ["https://rapidnative.com/", "RapidNative"],
    ]) {
      expect(isUtilityPage(url, title), url).toBe(false);
    }
    const finding = (url: string, topic: string) => ({
      capability: "seo-audit", kind: "audit_finding", key: `thin-content:${url}`, entityId: "a", subject: url, summary: "", score: null,
      data: { auditId: "a", issueCode: "thin-content", url, topic, keyword: topic.toLowerCase() }, at: NOW, depth: 0,
    });
    const rule = RULES.find((r) => r.id === "thin-page-article")!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const drafts = rule.propose([finding("https://rapidnative.com/contact", "Contact Us"), finding(PAGE, "Figma to Code Converter")] as any, CTX);
    expect(drafts.map((d) => d.input.topic)).toEqual(["Figma to Code Converter"]);
  });

  it("a strong thread proposes an article; a fair one does not", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedThread(db, "abc123", 77);
    await seedThread(db, "fair01", 45, "Something else");
    const open = await pass(db, list);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ rule: "reddit-question-article", capability: "seo-article" });
    // The keyword is from the org's own search; the title is Reddit's and marked as such.
    expect(open[0].input).toMatchObject({ topic: "What is the best AI app builder?", keyword: "ai app builder" });
    expect(open[0].editable.find((f) => f.name === "topic")?.fromWeb).toBe(true);
    expect(open[0].editable.find((f) => f.name === "keyword")?.fromWeb).toBeUndefined();
  });

  it("several strong threads from one keyword make one proposal, and none once an article has that keyword", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedThread(db, "abc123", 77, "What is the best AI app builder?");
    await seedThread(db, "abc124", 84, "Best AI tool for apps : r/reactnative");
    await seedThread(db, "other1", 70, "Fed up with FlutterFlow", undefined, "flutterflow alternative reddit");
    const open = await pass(db, list);
    expect(open.map((p) => [p.input.keyword, p.evidence.length]).sort()).toEqual([
      ["ai app builder", 2],
      ["flutterflow alternative", 1],
    ]);
    // The best thread gives the topic, without the community Google adds to it.
    expect(open.find((p) => p.input.keyword === "ai app builder")?.input.topic).toBe("Best AI tool for apps");

    await db.withOrg(ORG, (tx) =>
      tx.query(`insert into runs (org_id, topic, keyword, competitors, status) values ($1, 'Best AI app builders', 'ai app builder', '[]'::jsonb, 'drafting')`, [ORG]),
    );
    expect((await pass(db, list)).map((p) => p.input.keyword)).toEqual(["flutterflow alternative"]);
  });

  it("reads the keyword out of either kind of search", () => {
    expect(keywordOf("best ai app builder reddit")).toBe("ai app builder");
    expect(keywordOf('site:reddit.com/r/nocode (ai app builder OR "ai app builder")')).toBe("ai app builder");
    expect(keywordOf("flutterflow alternative reddit")).toBe("flutterflow alternative");
    expect(keywordOf("")).toBe("");
  });

  it("a published article proposes a Reddit scan for its keyword; an unpublished one does not", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await db.withOrg(ORG, (tx) =>
      tx.query(
        `insert into runs (org_id, topic, keyword, competitors, status) values
           ($1, 'How to convert Figma to code', 'figma to code', '[]'::jsonb, 'published'),
           ($1, 'Figma to code, again', 'Figma to Code', '[]'::jsonb, 'published'),
           ($1, 'A draft', 'draft keyword', '[]'::jsonb, 'awaiting_approval')`,
        [ORG],
      ),
    );
    const open = await pass(db, list);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ rule: "article-reddit-scan", capability: "reddit-threads" });
    expect(open[0].input).toEqual({ kind: "fresh", keywords: ["figma to code"] });
    expect(redditThreads.inputSchema.safeParse(open[0].input).success).toBe(true);
    const ranking = await pass(db, list, ORG, { now: NOW, freshScans: false });
    expect(ranking[0].input).toMatchObject({ kind: "ranking" });
  });

  it("an audit older than 30 days proposes a new one; a recent one does not", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedAudit(db, { thin: false });
    expect(await pass(db, list)).toEqual([]);
    const later = await pass(db, list, ORG, { now: new Date("2027-03-01T00:00:00Z"), freshScans: true });
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ rule: "stale-audit", capability: "seo-audit", input: { domain: "rapidnative.com" } });
  });
});

describe("proposals", () => {
  it("are made once, however often the brain runs", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedAudit(db);
    const first = await pass(db, list);
    const second = await pass(db, list);
    expect(second.map((p) => p.id)).toEqual(first.map((p) => p.id));
  });

  it("a dismissed proposal stays dismissed", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedAudit(db);
    const [p] = await pass(db, list);
    expect(await dismissProposal(db, ORG, p.id, "me@example.com")).toBe(true);
    expect(await pass(db, list)).toEqual([]);
    // Another org cannot decide it.
    expect(await dismissProposal(db, OTHER_ORG, p.id, "them@example.com")).toBe(false);
  });

  it("is withdrawn when its evidence goes, and returns if the evidence does", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    await seedAudit(db);
    const [p] = await pass(db, list);
    await seedAudit(db, { completedAt: new Date("2027-01-09T00:00:00Z"), thin: false });
    expect(await pass(db, list)).toEqual([]);
    await seedAudit(db, { completedAt: new Date("2027-01-09T12:00:00Z") });
    expect((await pass(db, list)).map((x) => x.id)).toEqual([p.id]);
  });

  it("one rule cannot flood the queue", async () => {
    const { db } = await createTestDb();
    const { list } = registry(db);
    for (let i = 0; i < MAX_OPEN_PER_RULE + 3; i++) await seedThread(db, `thr${i}aa`, 90 - i, `Question ${i}`, undefined, `best keyword ${i} reddit`);
    const open = await pass(db, list);
    expect(open).toHaveLength(MAX_OPEN_PER_RULE);
    // Deciding one makes room for the next.
    await dismissProposal(db, ORG, open[0].id, "me@example.com");
    expect(await pass(db, list)).toHaveLength(MAX_OPEN_PER_RULE);
  });
});

describe("approval", () => {
  const deps = (db: Db, brainWeeklyCostUsd = 20) => ({ db, brainWeeklyCostUsd });

  it("starts the capability once, with the person's edits, and records what it started", async () => {
    const { db } = await createTestDb();
    const { list, started } = registry(db);
    await seedAudit(db);
    const [p] = await pass(db, list);

    const edits = { topic: "Figma to React Native, step by step", keyword: "figma to react native", source: "forged", competitors: "x" };
    const [a, b] = await Promise.all([
      approveProposal(deps(db), list, ORG, p.id, edits, "me@example.com"),
      approveProposal(deps(db), list, ORG, p.id, edits, "me@example.com"),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(started).toHaveLength(1);
    // Only the editable fields changed; the source is still the server's.
    expect(started[0].input).toMatchObject({
      topic: "Figma to React Native, step by step",
      keyword: "figma to react native",
      competitors: [],
      source: { kind: "audit_finding", url: PAGE },
    });
    const all = await db.withOrg(ORG, (tx) => listProposals(tx));
    expect(all[0]).toMatchObject({ status: "started", decidedBy: "me@example.com", startedPath: `/runs/${started[0].id}` });
    // The article now exists, so the same page proposes nothing more.
    expect((await pass(db, list)).filter((x) => x.rule === "thin-page-article")).toEqual([]);
  });

  it("refuses input the capability's schema does not accept, and leaves the proposal open", async () => {
    const { db } = await createTestDb();
    const { list, started } = registry(db);
    await seedAudit(db);
    const [p] = await pass(db, list);
    expect(await approveProposal(deps(db), list, ORG, p.id, { topic: "x", keyword: "" }, "me@example.com")).toEqual({ ok: false, reason: "invalid-input" });
    expect(started).toEqual([]);
    expect((await pass(db, list))[0]).toMatchObject({ id: p.id, status: "proposed" });
  });

  it("another org cannot approve it", async () => {
    const { db } = await createTestDb();
    const { list, started } = registry(db);
    await seedAudit(db);
    const [p] = await pass(db, list);
    expect(await approveProposal(deps(db), list, OTHER_ORG, p.id, {}, "them@example.com")).toEqual({ ok: false, reason: "not-found" });
    expect(started).toEqual([]);
  });

  it("starts nothing once the weekly budget across agents is spent", async () => {
    const { db } = await createTestDb();
    const { list, started } = registry(db);
    await seedAudit(db);
    const [p] = await pass(db, list);
    await db.withOrg(ORG, async (tx) => {
      const [run] = await tx.query<{ id: string }>(`insert into runs (org_id, topic, keyword, competitors) values ($1, 'Spent', 'spent', '[]'::jsonb) returning id`, [ORG]);
      await tx.query(`insert into node_runs (org_id, run_id, node, status, cost_usd) values ($1, $2, 'draft', 'ok', 5)`, [ORG, run.id]);
    });
    expect(await approveProposal(deps(db, 5), list, ORG, p.id, {}, "me@example.com")).toEqual({ ok: false, reason: "budget" });
    expect(started).toEqual([]);
    expect((await approveProposal(deps(db, 6), list, ORG, p.id, {}, "me@example.com")).ok).toBe(true);
  });

  it("says why when the agent refuses, and leaves the proposal open", async () => {
    const { db } = await createTestDb();
    const fail = Object.assign(new Error("no profile"), { name: "NoRedditProfile" });
    const { list } = registry(db, { fail });
    await seedAudit(db);
    const [p] = await pass(db, list);
    const decision = await approveProposal(deps(db), list, ORG, p.id, {}, "me@example.com");
    expect(decision).toMatchObject({ ok: false, reason: "refused" });
    expect((await pass(db, list))[0].lastError).toContain("profile");
  });
});

describe("chains", () => {
  it("work the brain started carries its depth, and stops proposing at the limit", async () => {
    const { db } = await createTestDb();
    const { list, started } = registry(db);
    const deps = { db, brainWeeklyCostUsd: 20 };
    await seedAudit(db);

    // Step 1: a thin page (depth 0) -> an article.
    const [first] = await pass(db, list);
    expect(first.depth).toBe(0);
    await approveProposal(deps, list, ORG, first.id, {}, "me@example.com");
    await db.withOrg(ORG, (tx) => tx.query(`update runs set status = 'published' where id = $1`, [started[0].id]));

    // Step 2: that article (depth 1) -> a Reddit scan.
    const [second] = await pass(db, list);
    expect(second).toMatchObject({ rule: "article-reddit-scan", depth: 1 });
    await approveProposal(deps, list, ORG, second.id, {}, "me@example.com");

    // Step 3: a strong thread that scan found is at the limit, so it proposes nothing.
    await seedThread(db, "deep01", 88, "A question the scan found", started[1].id);
    const board = await db.withOrg(ORG, async (tx) => {
      await refreshBoard(tx, ORG, list);
      return loadBoard(tx);
    });
    expect(board.find((r) => r.kind === "reddit_opportunity")?.depth).toBe(MAX_DEPTH);
    expect(await pass(db, list)).toEqual([]);

    // The same thread found by a scan a person started would propose.
    await seedThread(db, "human1", 88, "A question a person's scan found", undefined, "best other thing reddit");
    expect((await pass(db, list)).map((p) => p.rule)).toEqual(["reddit-question-article"]);
  });
});

describe("duplicate articles", () => {
  it("finds an article on the same topic that is still in progress, ignoring case and spacing", async () => {
    const { db } = await createTestDb();
    const add = (orgId: string, topic: string, status: string) =>
      db.withOrg(orgId, (tx) =>
        tx.query(`insert into runs (org_id, topic, keyword, competitors, status) values ($1, $2, 'k', '[]'::jsonb, $3)`, [orgId, topic, status]),
      );
    await add(ORG, "Best AI mobile app builders compared", "awaiting_approval");
    await add(ORG, "An old one", "published");
    await add(ORG, "A rejected one", "rejected");
    await add(OTHER_ORG, "Someone else's topic", "drafting");
    const find = (topic: string) => db.withOrg(ORG, (tx) => articleInProgress(tx, topic));

    expect(await find("  best ai mobile  app builders COMPARED ")).toMatchObject({ status: "awaiting_approval" });
    expect(await find("An old one")).toBeNull();
    expect(await find("A rejected one")).toBeNull();
    expect(await find("Someone else's topic")).toBeNull();
    expect(await find("Best AI mobile app builders")).toBeNull();
    expect(await find("   ")).toBeNull();
  });
});
