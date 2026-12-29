import { describe, expect, it } from "vitest";
import { analyse, score } from "@/src/audit/analyse";
import { crawlabilityChecks } from "@/src/audit/checks/crawlability";
import { onPageChecks } from "@/src/audit/checks/on-page";
import { ISSUES } from "@/src/audit/issues";
import { analyseAudit, checkCrawl, collectPages, startCrawl, stopAudit } from "@/src/audit/run";
import type { CrawledPage, SiteInfo } from "@/src/audit/schemas";
import { createDataForSeoCrawler, createStubCrawler, stubPage, toCrawledPage } from "@/src/tools/crawler";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const site: SiteInfo = {
  domain: "x.example",
  hasSitemap: true,
  hasRobotsTxt: true,
  hasSsl: true,
  redirectsHttpToHttps: true,
  returns404ForMissingPages: true,
};
const page = (path: string, over: Partial<CrawledPage> = {}) => stubPage({ url: `https://x.example${path}`, ...over });
const codes = (findings: { issueCode: string; url: string | null }[], url?: string) =>
  findings.filter((f) => url === undefined || f.url === `https://x.example${url}`).map((f) => f.issueCode).sort();

describe("on-page checks", () => {
  it("a healthy page raises nothing", () => {
    expect(onPageChecks({ pages: [page("/")], site })).toEqual([]);
  });

  it("flags title, description, heading and content problems", () => {
    const findings = onPageChecks({
      site,
      pages: [
        page("/no-title", { title: null }),
        page("/long", { title: "x".repeat(71) }),
        page("/short", { title: "Pricing" }),
        page("/no-desc", { description: "  " }),
        page("/long-desc", { description: "d".repeat(161) }),
        page("/no-h1", { h1Count: 0 }),
        page("/two-h1", { h1Count: 2 }),
        page("/thin", { wordCount: 199 }),
        page("/dupe-content", { duplicateContent: true }),
      ],
    });
    expect(codes(findings, "/no-title")).toEqual(["title-missing"]);
    expect(codes(findings, "/long")).toEqual(["title-too-long"]);
    expect(codes(findings, "/short")).toEqual(["title-too-short"]);
    expect(codes(findings, "/no-desc")).toEqual(["description-missing"]);
    expect(codes(findings, "/long-desc")).toEqual(["description-too-long"]);
    expect(codes(findings, "/no-h1")).toEqual(["h1-missing"]);
    expect(codes(findings, "/two-h1")).toEqual(["h1-multiple"]);
    expect(codes(findings, "/thin")).toEqual(["thin-content"]);
    expect(codes(findings, "/dupe-content")).toEqual(["duplicate-content"]);
  });

  it("finds duplicate titles and descriptions regardless of case and spacing", () => {
    const findings = onPageChecks({
      site,
      pages: [
        page("/a", { title: "The Same Title Across Two Pages Here", description: "Same description text used on more than one page of this site." }),
        page("/b", { title: "the same  title across two pages here", description: "Same description text used on more than one page of this site." }),
        page("/c"),
      ],
    });
    expect(codes(findings, "/a")).toEqual(["description-duplicate", "title-duplicate"]);
    expect(codes(findings, "/b")).toEqual(["description-duplicate", "title-duplicate"]);
    expect(codes(findings, "/c")).toEqual([]);
  });

  it("ignores pages that are broken, redirects, or canonicalised to another URL", () => {
    const bad = { title: null, description: null, h1Count: 0, wordCount: 0 };
    const findings = onPageChecks({
      site,
      pages: [
        page("/gone", { ...bad, statusCode: 404, resourceType: "broken" }),
        page("/moved", { ...bad, statusCode: 301, resourceType: "redirect" }),
        page("/variant", { ...bad, canonical: "https://x.example/main" }),
      ],
    });
    expect(findings).toEqual([]);
  });
});

describe("crawlability checks", () => {
  it("flags broken pages, redirect chains, canonical and link problems", () => {
    const findings = crawlabilityChecks({
      site,
      pages: [
        page("/404", { statusCode: 404, resourceType: "broken" }),
        page("/500", { statusCode: 503, resourceType: "broken" }),
        page("/chain", { statusCode: 301, resourceType: "redirect", redirectTo: "https://x.example/b", flags: { redirect_chain: true } }),
        page("/links-broken", { linksToBrokenPages: true }),
        page("/links-redirect", { flags: { from_sitemap: true, has_links_to_redirects: true } }),
        page("/canon-broken", { flags: { from_sitemap: true, canonical_to_broken: true } }),
        page("/canon-redirect", { flags: { from_sitemap: true, canonical_to_redirect: true } }),
        page("/no-canon", { canonical: null }),
        page("/ok"),
      ],
    });
    expect(codes(findings, "/404")).toEqual(["page-4xx"]);
    expect(codes(findings, "/500")).toEqual(["page-5xx"]);
    expect(codes(findings, "/chain")).toEqual(["redirect-chain"]);
    expect(codes(findings, "/links-broken")).toEqual(["links-to-broken-pages"]);
    expect(codes(findings, "/links-redirect")).toEqual(["links-to-redirects"]);
    expect(codes(findings, "/canon-broken")).toEqual(["canonical-broken"]);
    expect(codes(findings, "/canon-redirect")).toEqual(["canonical-problem"]);
    expect(codes(findings, "/no-canon")).toEqual(["no-canonical"]);
    expect(codes(findings, "/ok")).toEqual([]);
  });

  it("raises site-wide findings, and stays silent when the crawler did not report a fact", () => {
    const broken = { ...site, hasSitemap: false, hasRobotsTxt: false, redirectsHttpToHttps: false, returns404ForMissingPages: false };
    expect(codes(crawlabilityChecks({ pages: [], site: broken }))).toEqual(["no-https-redirect", "no-robots-txt", "no-sitemap", "soft-404"]);
    const unknown = { ...site, hasSitemap: null, hasRobotsTxt: null, redirectsHttpToHttps: null, returns404ForMissingPages: null };
    expect(crawlabilityChecks({ pages: [page("/", { flags: { from_sitemap: false } })], site: unknown })).toEqual([]);
  });
});

describe("health score", () => {
  it("is 100 for a clean site and drops with errors more than warnings", () => {
    expect(analyse([page("/a"), page("/b")], site).healthScore).toBe(100);
    const f = (issueCode: string, url: string | null) => ({ issueCode, url, detail: "" });
    expect(score([f("title-missing", "/a")], 4)).toBe(75); // one of four pages has an error
    expect(score([f("h1-missing", "/a")], 4)).toBe(90); // a warning counts 40%
    expect(score([f("h1-multiple", "/a")], 4)).toBe(100); // notices do not count
    expect(score([f("title-missing", "/a"), f("h1-missing", "/a")], 4)).toBe(75); // worst issue per page
    expect(score([f("no-sitemap", null)], 4)).toBe(98); // site-wide warning
    expect(score([f("no-https-redirect", null)], 4)).toBe(95); // site-wide error
  });

  it("every issue in the catalogue has an explanation and a fix", () => {
    for (const [code, i] of Object.entries(ISSUES)) {
      expect(i.why.length, code).toBeGreaterThan(20);
      expect(i.fix.length, code).toBeGreaterThan(20);
    }
  });
});

describe("crawler mapping", () => {
  it("reduces a raw DataForSEO page record to a CrawledPage", () => {
    const p = toCrawledPage({
      resource_type: "html",
      status_code: 200,
      location: null,
      url: "https://x.example/",
      size: 418919,
      click_depth: 0,
      duplicate_content: false,
      broken_links: true,
      page_timing: { largest_contentful_paint: 1830.5 },
      meta: {
        title: "Home",
        description: "",
        htags: { h1: ["One"], h2: ["a", "b"] },
        canonical: "https://x.example/",
        internal_links_count: 96,
        inbound_links_count: 36,
        cumulative_layout_shift: 0.01,
        content: { plain_text_word_count: 1990 },
      },
      checks: { is_orphan_page: false, from_sitemap: true, weird: "not a boolean" },
    });
    expect(p).toMatchObject({
      url: "https://x.example/", statusCode: 200, title: "Home", description: null, h1Count: 1, wordCount: 1990,
      clickDepth: 0, inboundLinksCount: 36, linksToBrokenPages: true, lcpMs: 1830.5, cls: 0.01,
      flags: { is_orphan_page: false, from_sitemap: true },
    });
  });

  it("copes with a redirect record that has no meta", () => {
    const p = toCrawledPage({ resource_type: "redirect", status_code: 307, location: "https://x.example/new", url: "https://x.example/old" });
    expect(p).toMatchObject({ statusCode: 307, redirectTo: "https://x.example/new", title: null, h1Count: 0, flags: {} });
  });
});

describe("DataForSEO crawler", () => {
  const crawler = (response: unknown) =>
    createDataForSeoCrawler({
      login: "l",
      password: "p",
      baseUrl: "https://api.dataforseo.com",
      fetch: (async () => new Response(JSON.stringify(response))) as never,
    });

  it("treats a queued crawl as not finished rather than as a failure", async () => {
    const status = await crawler({
      status_code: 20000,
      tasks: [{ status_code: 40602, status_message: "Task In Queue.", result: null }],
    }).status("task-1", "x.example");
    expect(status).toMatchObject({ finished: false, pagesCrawled: 0, site: { domain: "x.example", hasSitemap: null } });
  });

  it("reads progress and site facts from the crawl summary", async () => {
    const status = await crawler({
      status_code: 20000,
      tasks: [{
        status_code: 20000,
        result: [{
          crawl_progress: "finished",
          crawl_status: { pages_crawled: 87 },
          domain_info: { checks: { sitemap: true, robots_txt: false, ssl: true, test_https_redirect: true, test_page_not_found: false } },
        }],
      }],
    }).status("task-1", "x.example");
    expect(status).toEqual({
      finished: true,
      pagesCrawled: 87,
      site: { domain: "x.example", hasSitemap: true, hasRobotsTxt: false, hasSsl: true, redirectsHttpToHttps: true, returns404ForMissingPages: false },
    });
  });

  it("still fails on a real error", async () => {
    await expect(
      crawler({ status_code: 20000, tasks: [{ status_code: 40401, status_message: "Task Not Found." }] }).status("t", "x.example"),
    ).rejects.toThrow(/40401/);
  });
});

describe("audit run (database)", () => {
  async function setup() {
    const { db } = await createTestDb();
    const auditId = await db.withOrg(ORG, async (tx) => {
      const [s] = await tx.query<{ id: string }>(`insert into sites (org_id, domain) values ($1, 'stub.example') returning id`, [ORG]);
      const [a] = await tx.query<{ id: string }>(`insert into audits (org_id, site_id, max_pages) values ($1, $2, 100) returning id`, [ORG, s.id]);
      return a.id;
    });
    return { db, auditId, ctx: { db, crawler: createStubCrawler(), orgId: ORG, auditId } };
  }

  it("crawls, stores pages, runs checks and saves a score; repeating a step is safe", async () => {
    const { db, auditId, ctx } = await setup();
    await startCrawl(ctx);
    await startCrawl(ctx);
    expect(await checkCrawl(ctx)).toBe(true);
    await collectPages(ctx);
    await collectPages(ctx);
    const result = await analyseAudit(ctx);
    const again = await analyseAudit(ctx);
    expect(again).toEqual(result);
    expect(result.pages).toBe(5);

    const [audit] = await db.withOrg(ORG, (tx) =>
      tx.query<{ status: string; health_score: number; theme_scores: Record<string, number> }>(
        `select status, health_score, theme_scores from audits where id = $1`, [auditId]),
    );
    expect(audit.status).toBe("completed");
    expect(audit.health_score).toBe(result.healthScore);
    expect(Object.keys(audit.theme_scores).sort()).toEqual(["crawlability", "on-page"]);

    const found = await db.withOrg(ORG, (tx) =>
      tx.query<{ issue_code: string; severity: string }>(`select issue_code, severity from audit_findings where audit_id = $1`, [auditId]),
    );
    expect(found.length).toBe(result.findings);
    expect(found.map((f) => f.issue_code)).toEqual(
      expect.arrayContaining(["no-robots-txt", "page-4xx", "title-duplicate", "title-too-short", "thin-content", "description-missing", "h1-missing"]),
    );
  });

  it("stopping marks the audit stopped, stops the crawl, and later steps cannot revive it", async () => {
    const { db, auditId, ctx } = await setup();
    const stoppedTasks: string[] = [];
    const crawler = { ...ctx.crawler, stop: async (id: string) => void stoppedTasks.push(id) };
    await startCrawl(ctx);

    expect(await stopAudit({ ...ctx, orgId: OTHER_ORG, crawler })).toBeNull(); // not theirs
    expect(await stopAudit({ ...ctx, crawler })).not.toBeNull();
    expect(stoppedTasks.length).toBe(1);
    expect(await stopAudit({ ...ctx, crawler })).toBeNull(); // already stopped

    // A step that was mid-flight when the stop arrived must not move the audit on.
    await collectPages(ctx);
    await analyseAudit(ctx);
    const [audit] = await db.withOrg(ORG, (tx) => tx.query<{ status: string }>(`select status from audits where id = $1`, [auditId]));
    expect(audit.status).toBe("stopped");
  });

  it("another org cannot see the audit, its pages or its findings", async () => {
    const { db, ctx } = await setup();
    await startCrawl(ctx);
    await checkCrawl(ctx);
    await collectPages(ctx);
    await analyseAudit(ctx);
    for (const table of ["sites", "audits", "crawled_pages", "audit_findings"]) {
      const rows = await db.withOrg(OTHER_ORG, (tx) => tx.query(`select 1 from ${table}`));
      expect(rows, table).toEqual([]);
    }
  });
});
