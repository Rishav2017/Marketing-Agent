import { describe, expect, it } from "vitest";
import {
  articlesForPages,
  canRetry,
  canStartArticle,
  loadFindingForArticle,
  sourceOf,
  suggestArticle,
} from "@/src/handoffs/audit-to-article";
import { RunInput } from "@/src/schemas";
import type { Db } from "@/src/db/client";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const PAGE = "https://rapidnative.com/tools/figma-to-code";

/** One audit with a thin page and a long-title page; returns the finding ids. */
async function seedAudit(db: Db, orgId = ORG, title: string | null = "Figma to Code Converter | RapidNative") {
  return db.withOrg(orgId, async (tx) => {
    const [site] = await tx.query<{ id: string }>(
      `insert into sites (org_id, domain) values ($1, 'rapidnative.com') returning id`,
      [orgId],
    );
    const [audit] = await tx.query<{ id: string }>(
      `insert into audits (org_id, site_id, max_pages, status) values ($1, $2, 100, 'completed') returning id`,
      [orgId, site.id],
    );
    await tx.query(
      `insert into crawled_pages (org_id, audit_id, url, status_code, data) values ($1, $2, $3, 200, $4::text::jsonb)`,
      [orgId, audit.id, PAGE, JSON.stringify({ title })],
    );
    const add = async (code: string, severity: string, url: string | null) =>
      (
        await tx.query<{ id: string }>(
          `insert into audit_findings (org_id, audit_id, theme, severity, issue_code, url, detail)
           values ($1, $2, 'on-page', $3, $4, $5, '120 words') returning id`,
          [orgId, audit.id, severity, code, url],
        )
      )[0].id;
    return {
      auditId: audit.id,
      thin: await add("thin-content", "warning", PAGE),
      longTitle: await add("title-too-long", "warning", PAGE),
      siteWide: await add("thin-content", "warning", null),
    };
  });
}

describe("which findings can start an article", () => {
  it("only thin content, for now", () => {
    expect(canStartArticle("thin-content")).toBe(true);
    expect(canStartArticle("title-too-long")).toBe(false);
    expect(canStartArticle("duplicate-content")).toBe(false);
  });
});

describe("suggested topic and keyword", () => {
  const suggest = (title: string | null, url = PAGE) => suggestArticle({ title, url, domain: "rapidnative.com" });

  it("uses the page title without the site's name", () => {
    expect(suggest("Figma to Code Converter | RapidNative")).toEqual({
      topic: "Figma to Code Converter",
      keyword: "figma to code converter",
    });
    expect(suggest("RapidNative - Convert a Screenshot to an App")).toEqual({
      topic: "Convert a Screenshot to an App",
      keyword: "convert a screenshot to an app",
    });
  });

  it("takes the most descriptive part of a title with several", () => {
    expect(suggest("App Showcase - Production-Ready Mobile App Examples | RapidNative").topic).toBe(
      "Production-Ready Mobile App Examples",
    );
    expect(suggest("Report a Bug — RapidNative | RapidNative").topic).toBe("Report a Bug");
  });

  it("keeps hyphenated words whole", () => {
    expect(suggest("AI-powered app builder | RapidNative").topic).toBe("AI-powered app builder");
  });

  it("falls back to the address when the title is missing or is only the site's name", () => {
    expect(suggest(null)).toEqual({ topic: "Figma to code", keyword: "figma to code" });
    expect(suggest("RapidNative")).toEqual({ topic: "Figma to code", keyword: "figma to code" });
  });

  it("suggests nothing for a home page with no usable title", () => {
    expect(suggest(null, "https://rapidnative.com/")).toEqual({ topic: "", keyword: "" });
  });

  it("caps length and strips control characters from crawled text", () => {
    const s = suggest(`Guide\u0000 to\n things ${"x".repeat(400)}`);
    expect(s.topic.length).toBeLessThanOrEqual(200);
    expect(s.keyword.length).toBeLessThanOrEqual(100);
    expect(s.topic).not.toMatch(/[\u0000-\u001f]/);
  });

  it("produces input the article capability accepts", () => {
    const s = suggest("Figma to Code Converter | RapidNative");
    expect(RunInput.safeParse({ ...s, competitors: [] }).success).toBe(true);
  });
});

describe("loading a finding", () => {
  it("returns an eligible finding with its page title and site", async () => {
    const { db } = await createTestDb();
    const ids = await seedAudit(db);
    const finding = await db.withOrg(ORG, (tx) => loadFindingForArticle(tx, ids.thin));
    expect(finding).toEqual({
      auditId: ids.auditId,
      issueCode: "thin-content",
      url: PAGE,
      detail: "120 words",
      domain: "rapidnative.com",
      title: "Figma to Code Converter | RapidNative",
    });
    expect(sourceOf(finding!)).toEqual({ kind: "audit_finding", auditId: ids.auditId, issueCode: "thin-content", url: PAGE });
  });

  it("refuses a finding that an article cannot answer, and one with no page", async () => {
    const { db } = await createTestDb();
    const ids = await seedAudit(db);
    expect(await db.withOrg(ORG, (tx) => loadFindingForArticle(tx, ids.longTitle))).toBeNull();
    expect(await db.withOrg(ORG, (tx) => loadFindingForArticle(tx, ids.siteWide))).toBeNull();
  });

  it("does not find another org's finding", async () => {
    const { db } = await createTestDb();
    const ids = await seedAudit(db, OTHER_ORG);
    expect(await db.withOrg(ORG, (tx) => loadFindingForArticle(tx, ids.thin))).toBeNull();
    expect(await db.withOrg(OTHER_ORG, (tx) => loadFindingForArticle(tx, ids.thin))).not.toBeNull();
  });
});

describe("articles started from a page", () => {
  // Each run is created a minute after the one before, so "latest" is never a tie.
  let minute = 0;
  const startRun = (db: Db, orgId: string, topic: string, source: object | null, status = "queued") =>
    db.withOrg(orgId, async (tx) => {
      const [r] = await tx.query<{ id: string }>(
        `insert into runs (org_id, topic, keyword, status, source, created_at)
         values ($1, $2, 'kw', $3, $4::text::jsonb, now() + make_interval(mins => $5::int)) returning id`,
        [orgId, topic, status, source ? JSON.stringify(source) : null, minute++],
      );
      return r.id;
    });

  it("returns the latest article per page, matched by issue and URL across audits", async () => {
    const { db } = await createTestDb();
    const ids = await seedAudit(db);
    const source = { kind: "audit_finding", auditId: ids.auditId, issueCode: "thin-content", url: PAGE };
    await startRun(db, ORG, "First try", source, "rejected");
    // A later audit of the same site has a different audit id; the URL still matches.
    const second = await startRun(db, ORG, "Second try", { ...source, auditId: "11111111-1111-4111-8111-111111111111" });
    await startRun(db, ORG, "By hand", null);
    await startRun(db, ORG, "Other issue", { ...source, issueCode: "duplicate-content" });

    const found = await db.withOrg(ORG, (tx) => articlesForPages(tx, "thin-content", [PAGE, "https://rapidnative.com/x"]));
    expect([...found.keys()]).toEqual([PAGE]);
    expect(found.get(PAGE)).toEqual({ runId: second, status: "queued", topic: "Second try" });
  });

  it("does not show another org's article", async () => {
    const { db } = await createTestDb();
    const ids = await seedAudit(db, OTHER_ORG);
    await startRun(db, OTHER_ORG, "Theirs", { kind: "audit_finding", auditId: ids.auditId, issueCode: "thin-content", url: PAGE });
    expect((await db.withOrg(ORG, (tx) => articlesForPages(tx, "thin-content", [PAGE]))).size).toBe(0);
  });

  it("offers another try only after a run that produced no article", () => {
    expect(["rejected", "halted", "failed", "needs_human"].every(canRetry)).toBe(true);
    expect(["queued", "drafting", "awaiting_approval", "published"].some(canRetry)).toBe(false);
  });
});
