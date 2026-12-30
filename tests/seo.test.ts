import { describe, expect, it } from "vitest";
import { loadBoard, refreshBoard } from "@/src/brain/board";
import { RULES } from "@/src/brain/rules";
import { seoDomain } from "@/src/capabilities/seo-domain";
import { seoPositions } from "@/src/capabilities/seo-positions";
import { validateCapability } from "@/src/capability";
import type { Db } from "@/src/db/client";
import { analysedDomains, fetchReport, loadReport, lookupsToday, markReportFailed, reusableReport } from "@/src/seo/domain";
import { addKeywords, beginCheck, checkKeyword, finishCheck, latestCheck, listKeywords, removeKeyword, sameSite } from "@/src/seo/positions";
import { createStubSeoData, readResult } from "@/src/tools/seo-data";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const newReport = async (db: Db, domain: string, orgId = ORG) =>
  (await db.withOrg(orgId, (tx) => tx.query<{ id: string }>(`insert into domain_reports (org_id, domain) values ($1, $2) returning id`, [orgId, domain])))[0].id;
const newCheck = async (db: Db, orgId = ORG) =>
  (await db.withOrg(orgId, (tx) => tx.query<{ id: string }>(`insert into position_checks (org_id) values ($1) returning id`, [orgId])))[0].id;

describe("the SEO capabilities", () => {
  it("conform to the contract", () => {
    expect(validateCapability(seoDomain)).toEqual([]);
    expect(validateCapability(seoPositions)).toEqual([]);
    expect(seoDomain.inputSchema.parse({ domain: "https://www.Example.com/pricing" })).toEqual({ domain: "example.com" });
    expect(seoDomain.inputSchema.safeParse({ domain: "not a domain" }).success).toBe(false);
  });
});

describe("a domain report", () => {
  it("stores the overview, keywords and pages, and keeps text from the web as data", async () => {
    const { db } = await createTestDb();
    const seoData = createStubSeoData();
    const reportId = await newReport(db, "rival.com");
    await fetchReport({ db, seoData, orgId: ORG, reportId });

    const report = await db.withOrg(ORG, (tx) => loadReport(tx, { domain: "rival.com" }));
    expect(report).toMatchObject({ id: reportId, status: "completed", domain: "rival.com" });
    expect(report!.overview!.keywords).toBeGreaterThan(0);
    expect(report!.keywords).toHaveLength(4);
    expect(report!.pages).toHaveLength(3);
    // A keyword that reads like an instruction is stored and nothing else happens.
    expect(report!.keywords.some((k) => k.keyword.startsWith("IGNORE ALL PREVIOUS"))).toBe(true);
    const [{ n }] = await db.withOrg(ORG, (tx) => tx.query<{ n: number }>(`select count(*)::int as n from brain_proposals`));
    expect(n).toBe(0);
    expect(seoData.calls.sort()).toEqual(["keywords:rival.com", "overview:rival.com", "pages:rival.com"]);
  });

  it("is still a report when the top pages cannot be read, and fails when the keywords cannot", async () => {
    const { db } = await createTestDb();
    const noPages = await newReport(db, "a.com");
    await fetchReport({ db, seoData: createStubSeoData({ fail: (w) => w.startsWith("pages:") }), orgId: ORG, reportId: noPages });
    expect(await db.withOrg(ORG, (tx) => loadReport(tx, { id: noPages }))).toMatchObject({ status: "completed", pages: [] });

    const broken = await newReport(db, "b.com");
    await expect(fetchReport({ db, seoData: createStubSeoData({ fail: (w) => w.startsWith("keywords:") }), orgId: ORG, reportId: broken })).rejects.toThrow();
    await markReportFailed({ db, orgId: ORG, reportId: broken }, "stub seo data failed");
    expect(await db.withOrg(ORG, (tx) => loadReport(tx, { id: broken }))).toMatchObject({ status: "failed", error: "stub seo data failed" });
  });

  it("is reused while it is recent or on its way, and counted towards the day's lookups", async () => {
    const { db } = await createTestDb();
    const first = await newReport(db, "rival.com");
    expect(await db.withOrg(ORG, (tx) => reusableReport(tx, "rival.com"))).toBe(first); // still queued
    await fetchReport({ db, seoData: createStubSeoData(), orgId: ORG, reportId: first });
    expect(await db.withOrg(ORG, (tx) => reusableReport(tx, "rival.com"))).toBe(first); // finished just now
    expect(await db.withOrg(ORG, (tx) => reusableReport(tx, "other.com"))).toBeNull();

    await db.withOrg(ORG, (tx) => tx.query(`update domain_reports set completed_at = now() - interval '8 days', created_at = now() - interval '8 days'`));
    expect(await db.withOrg(ORG, (tx) => reusableReport(tx, "rival.com"))).toBeNull(); // too old: a new lookup is due
    expect(await db.withOrg(ORG, (tx) => lookupsToday(tx))).toBe(0);
    await newReport(db, "rival.com");
    expect(await db.withOrg(ORG, (tx) => lookupsToday(tx))).toBe(1);
    expect(await db.withOrg(ORG, (tx) => analysedDomains(tx))).toEqual(["rival.com"]);
  });

  it("belongs to one organisation", async () => {
    const { db } = await createTestDb();
    const reportId = await newReport(db, "rival.com");
    expect(await db.withOrg(OTHER_ORG, (tx) => loadReport(tx, { id: reportId }))).toBeNull();
    expect(await db.withOrg(OTHER_ORG, (tx) => reusableReport(tx, "rival.com"))).toBeNull();
    expect(await db.withOrg(OTHER_ORG, (tx) => analysedDomains(tx))).toEqual([]);
  });
});

describe("position tracking", () => {
  it("adds keywords once each, tidied, up to the organisation's limit", async () => {
    const { db } = await createTestDb();
    const add = (keywords: string[], max = 3) => db.withOrg(ORG, (tx) => addKeywords(tx, ORG, "example.com", keywords, max));
    expect(await add(["  AI App   Builder ", "ai app builder", "x", "no code app"])).toEqual({ added: 2, skipped: 0 });
    expect(await add(["ai app builder"])).toEqual({ added: 0, skipped: 0 });
    expect(await add(["third", "fourth"])).toEqual({ added: 1, skipped: 1 });
    const keywords = await db.withOrg(ORG, (tx) => listKeywords(tx));
    expect(keywords.map((k) => k.keyword)).toEqual(["ai app builder", "no code app", "third"]);
    expect(keywords[0]).toMatchObject({ position: undefined, checkedAt: null });
  });

  it("matches the site and its subdomains, not a look-alike", () => {
    expect(sameSite("www.example.com", "example.com")).toBe(true);
    expect(sameSite("blog.example.com", "example.com")).toBe(true);
    expect(sameSite("notexample.com", "example.com")).toBe(false);
    expect(sameSite("example.com.evil.test", "example.com")).toBe(false);
  });

  it("reads the site from the breadcrumb when Google gives a redirect link", () => {
    expect(readResult({ domain: "www.example.com", url: "https://www.example.com/pricing" })).toEqual({ domain: "www.example.com", url: "https://www.example.com/pricing" });
    expect(
      readResult({ domain: "google.com", url: "https://google.com/goto?url=CAEScgHE", breadcrumb: "https://www.example.com › Tools" }),
    ).toEqual({ domain: "www.example.com", url: "" });
    // A redirect link with nothing to say whose page it is cannot be counted for anyone.
    expect(readResult({ domain: "google.com", url: "https://google.com/goto?url=CAEScgHE", breadcrumb: "" })).toBeNull();
    // Google's own pages are still Google's.
    expect(readResult({ domain: "google.com", url: "https://google.com/maps" })).toEqual({ domain: "google.com", url: "https://google.com/maps" });
  });

  it("records where the site stands, and null when it is not in the results", async () => {
    const { db } = await createTestDb();
    const seoData = createStubSeoData();
    await db.withOrg(ORG, (tx) => addKeywords(tx, ORG, "example.com", ["ai app builder", "missing keyword"], 25));
    const checkId = await newCheck(db);
    const ctx = { db, seoData, orgId: ORG, checkId };
    const ids = await beginCheck(ctx);
    expect(ids).toHaveLength(2);
    for (const id of ids) await checkKeyword(ctx, id);
    await checkKeyword(ctx, ids[0]); // a step that runs twice is counted once
    expect(await finishCheck(ctx)).toEqual({ checked: 2, failed: 0 });

    const keywords = await db.withOrg(ORG, (tx) => listKeywords(tx));
    expect(keywords.find((k) => k.keyword === "ai app builder")).toMatchObject({ position: 14, url: "https://www.example.com/pricing" });
    expect(keywords.find((k) => k.keyword === "missing keyword")).toMatchObject({ position: null, url: null });
    expect(await db.withOrg(ORG, (tx) => latestCheck(tx))).toMatchObject({ status: "completed", total: 2, checked: 2 });
  });

  it("shows the change since the check before", async () => {
    const { db } = await createTestDb();
    await db.withOrg(ORG, (tx) => addKeywords(tx, ORG, "example.com", ["ai app builder"], 25));
    const [{ id: keywordId }] = await db.withOrg(ORG, (tx) => tx.query<{ id: string }>(`select id from tracked_keywords`));
    const old = await newCheck(db);
    await db.withOrg(ORG, (tx) =>
      tx.query(`insert into keyword_positions (org_id, check_id, keyword_id, position, checked_at) values ($1, $2, $3, 22, now() - interval '7 days')`, [ORG, old, keywordId]),
    );
    const checkId = await newCheck(db);
    await checkKeyword({ db, seoData: createStubSeoData(), orgId: ORG, checkId }, keywordId);
    expect((await db.withOrg(ORG, (tx) => listKeywords(tx)))[0]).toMatchObject({ position: 14, previous: 22 });
  });

  it("counts a search that fails and fails the check only when none worked", async () => {
    const { db } = await createTestDb();
    await db.withOrg(ORG, (tx) => addKeywords(tx, ORG, "example.com", ["good one", "bad one"], 25));
    const some = { db, seoData: createStubSeoData({ fail: (w) => w.includes("bad") }), orgId: ORG, checkId: await newCheck(db) };
    for (const id of await beginCheck(some)) await checkKeyword(some, id);
    expect(await finishCheck(some)).toEqual({ checked: 1, failed: 1 });

    const none = { db, seoData: createStubSeoData({ fail: () => true }), orgId: ORG, checkId: await newCheck(db) };
    for (const id of await beginCheck(none)) await checkKeyword(none, id);
    await expect(finishCheck(none)).rejects.toThrow(/None of the keywords/);
  });

  it("keeps every organisation's keywords and positions to itself", async () => {
    const { db } = await createTestDb();
    await db.withOrg(ORG, (tx) => addKeywords(tx, ORG, "example.com", ["ai app builder"], 25));
    const [{ id }] = await db.withOrg(ORG, (tx) => tx.query<{ id: string }>(`select id from tracked_keywords`));
    expect(await db.withOrg(OTHER_ORG, (tx) => listKeywords(tx))).toEqual([]);
    await db.withOrg(OTHER_ORG, (tx) => removeKeyword(tx, id));
    expect(await db.withOrg(ORG, (tx) => listKeywords(tx))).toHaveLength(1);
    await db.withOrg(ORG, (tx) => removeKeyword(tx, id));
    expect(await db.withOrg(ORG, (tx) => listKeywords(tx))).toHaveLength(0);
  });
});

describe("what the brain makes of positions", () => {
  const NOW = new Date("2027-02-01T00:00:00Z");
  async function checked(db: Db, keywords: string[]) {
    await db.withOrg(ORG, (tx) => addKeywords(tx, ORG, "example.com", keywords, 25));
    const ctx = { db, seoData: createStubSeoData(), orgId: ORG, checkId: await newCheck(db) };
    for (const id of await beginCheck(ctx)) await checkKeyword(ctx, id);
    await finishCheck(ctx);
    return db.withOrg(ORG, async (tx) => {
      await refreshBoard(tx, ORG, [seoPositions]);
      return loadBoard(tx);
    });
  }
  const rule = (id: string) => RULES.find((r) => r.id === id)!;

  it("a keyword on page two proposes an article; one that does not rank does not", async () => {
    const { db } = await createTestDb();
    const board = await checked(db, ["ai app builder", "missing keyword"]);
    expect(board.filter((r) => r.kind === "keyword_position")).toHaveLength(2);
    const drafts = rule("striking-distance-article").propose(board, { now: NOW, freshScans: false });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      key: "example.com:ai app builder",
      input: { topic: "Ai app builder", keyword: "ai app builder", competitors: [] },
    });
    // The keyword was typed by the organisation, so it is not marked as text from the web.
    expect(drafts[0].editable.some((f) => f.fromWeb)).toBe(false);
  });

  it("proposes a new check only when the last one is more than a week old", async () => {
    const { db } = await createTestDb();
    const board = await checked(db, ["ai app builder"]);
    const stale = rule("stale-positions");
    expect(stale.propose(board, { now: new Date(), freshScans: false })).toEqual([]);
    const later = stale.propose(board, { now: new Date(Date.now() + 8 * 86_400_000), freshScans: false });
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ title: "Check keyword positions again", input: {} });
  });
});
