import { CrawledPage, SiteInfo } from "../audit/schemas";
import { createDataForSeoClient, DataForSeoError, type DataForSeoAuth } from "../dataforseo-client";

/** Crawls a site in the background and reports what it found. */
export type Crawler = {
  start(domain: string, maxPages: number): Promise<{ taskId: string }>;
  status(taskId: string, domain: string): Promise<{ finished: boolean; pagesCrawled: number; site: SiteInfo }>;
  pages(taskId: string): Promise<CrawledPage[]>;
  /** Ask the crawler to stop a crawl that is still running. */
  stop(taskId: string): Promise<void>;
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const boolOrNull = (v: unknown) => (typeof v === "boolean" ? v : null);

/** One raw DataForSEO page record, reduced to our CrawledPage. */
export function toCrawledPage(item: Json): CrawledPage {
  const meta = obj(item.meta);
  const flags: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(obj(item.checks))) if (typeof v === "boolean") flags[k] = v;
  const h1 = obj(meta.htags).h1;
  return CrawledPage.parse({
    url: String(item.url ?? ""),
    statusCode: int(item.status_code),
    resourceType: String(item.resource_type ?? "unknown"),
    redirectTo: strOrNull(item.location),
    title: strOrNull(meta.title),
    description: strOrNull(meta.description),
    h1Count: Array.isArray(h1) ? h1.length : 0,
    canonical: strOrNull(meta.canonical),
    wordCount: int(obj(meta.content).plain_text_word_count),
    clickDepth: numOrNull(item.click_depth),
    internalLinksCount: int(meta.internal_links_count),
    inboundLinksCount: int(meta.inbound_links_count),
    duplicateContent: item.duplicate_content === true,
    linksToBrokenPages: item.broken_links === true,
    sizeBytes: int(item.size),
    lcpMs: numOrNull(obj(item.page_timing).largest_contentful_paint),
    cls: numOrNull(meta.cumulative_layout_shift),
    flags,
  });
}

const TASK_IN_QUEUE = 40602;

export function createDataForSeoCrawler(cfg: DataForSeoAuth): Crawler {
  const request = createDataForSeoClient(cfg);
  return {
    async start(domain, maxPages) {
      const { id } = await request("on_page/task_post", { target: domain, max_crawl_pages: maxPages });
      if (!id) throw new Error("DataForSEO did not return a crawl task id");
      return { taskId: id };
    },

    async status(taskId, domain) {
      let summary: Json;
      try {
        summary = (await request(`on_page/summary/${taskId}`)).result[0] ?? {};
      } catch (err) {
        // For a few seconds after a crawl is created, DataForSEO answers "Task In Queue".
        if (err instanceof DataForSeoError && err.code === TASK_IN_QUEUE) summary = {};
        else throw err;
      }
      const checks = obj(obj(summary.domain_info).checks);
      return {
        finished: summary.crawl_progress === "finished",
        pagesCrawled: int(obj(summary.crawl_status).pages_crawled),
        site: SiteInfo.parse({
          domain,
          hasSitemap: boolOrNull(checks.sitemap),
          hasRobotsTxt: boolOrNull(checks.robots_txt),
          hasSsl: boolOrNull(checks.ssl),
          redirectsHttpToHttps: boolOrNull(checks.test_https_redirect),
          returns404ForMissingPages: boolOrNull(checks.test_page_not_found),
        }),
      };
    },

    async stop(taskId) {
      await request("on_page/force_stop", { id: taskId });
    },
    async pages(taskId) {
      const out: CrawledPage[] = [];
      const limit = 1000;
      for (let offset = 0; ; offset += limit) {
        const result = (await request("on_page/pages", { id: taskId, limit, offset })).result[0] ?? {};
        const items = Array.isArray(result.items) ? (result.items as Json[]) : [];
        for (const item of items) if (item && typeof item.url === "string") out.push(toCrawledPage(item));
        if (items.length < limit) break;
      }
      return out;
    },
  };
}

/** Fake crawler for local runs without DataForSEO, and for tests. */
export function createStubCrawler(pages: CrawledPage[] = STUB_PAGES): Crawler {
  return {
    async start() {
      return { taskId: "stub-crawl" };
    },
    async status(_taskId, domain) {
      return {
        finished: true,
        pagesCrawled: pages.length,
        site: { domain, hasSitemap: true, hasRobotsTxt: false, hasSsl: true, redirectsHttpToHttps: true, returns404ForMissingPages: true },
      };
    },
    async stop() {},
    async pages() {
      return pages;
    },
  };
}

export function stubPage(over: Partial<CrawledPage> & { url: string }): CrawledPage {
  return {
    statusCode: 200,
    resourceType: "html",
    redirectTo: null,
    title: `A sufficiently long title for ${over.url.split("/").pop() || "home"}`,
    description: `A description of reasonable length that explains what ${over.url} is about for searchers.`,
    h1Count: 1,
    canonical: over.url,
    wordCount: 800,
    clickDepth: 1,
    internalLinksCount: 20,
    inboundLinksCount: 5,
    duplicateContent: false,
    linksToBrokenPages: false,
    sizeBytes: 100_000,
    lcpMs: 1200,
    cls: 0.02,
    flags: { from_sitemap: true },
    ...over,
  };
}

const STUB_PAGES: CrawledPage[] = [
  stubPage({ url: "https://stub.example/" }),
  stubPage({ url: "https://stub.example/pricing", title: "Pricing", wordCount: 120 }),
  stubPage({ url: "https://stub.example/blog/a", title: "Same title on two different blog posts here", description: null }),
  stubPage({ url: "https://stub.example/blog/b", title: "Same title on two different blog posts here", h1Count: 0 }),
  stubPage({ url: "https://stub.example/old", statusCode: 404, resourceType: "broken", title: null, canonical: null }),
];
