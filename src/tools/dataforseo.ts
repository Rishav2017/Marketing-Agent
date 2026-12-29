import { createDataForSeoClient, type DataForSeoAuth } from "../dataforseo-client";
import { CompetitorPage, KeywordData, SerpData } from "../schemas";
import type { ResearchTools } from "./research-tools";

export type DataForSeoConfig = DataForSeoAuth & {
  /** DataForSEO location code, e.g. 2840 = United States. */
  locationCode: number;
  languageCode: string;
};

type Json = Record<string, unknown>;

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Json[]) : []);
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

/**
 * Real research data from DataForSEO, behind the same three functions as the
 * stub. Responses are read defensively (missing fields become empty values)
 * and every string is cut to the schema caps before it reaches the agent.
 */
export function createDataForSeoResearchTools(cfg: DataForSeoConfig): ResearchTools {
  const request = createDataForSeoClient(cfg);
  const locale = { location_code: cfg.locationCode, language_code: cfg.languageCode };
  const post = async (endpoint: string, task: Json): Promise<Json> => (await request(endpoint, task)).result[0] ?? {};

  return {
    async searchSerp(keyword) {
      // Without resolve_goto_urls, Google's redirect links come back instead of the pages' own URLs.
      const result = await post("serp/google/organic/live/regular", {
        keyword,
        ...locale,
        depth: 10,
        resolve_goto_urls: true,
      });
      const results = arr(result.items)
        .filter((item) => item.type === "organic")
        .map((item) => ({ ...item, ...obj(item.organic) }))
        .filter((item) => typeof item.url === "string" && URL.canParse(item.url as string))
        .slice(0, 10)
        .map((item, i) => ({
          position: num(item.rank_group) || i + 1,
          url: item.url as string,
          title: clip(item.title, 300),
          snippet: clip(item.description, 1500),
        }));
      return SerpData.parse({ keyword: clip(keyword, 300), results });
    },

    async getKeywordData(keyword) {
      const [overview, related] = await Promise.all([
        post("dataforseo_labs/google/keyword_overview/live", { keywords: [keyword], ...locale }),
        post("dataforseo_labs/google/related_keywords/live", { keyword, ...locale, limit: 20 }),
      ]);
      const item = arr(overview.items)[0] ?? {};
      const relatedKeywords = new Set<string>();
      for (const r of arr(related.items)) {
        const own = obj(r.keyword_data).keyword;
        for (const k of [own, ...(Array.isArray(r.related_keywords) ? r.related_keywords : [])]) {
          if (typeof k === "string" && k && k.toLowerCase() !== keyword.toLowerCase()) relatedKeywords.add(clip(k, 300));
        }
      }
      return KeywordData.parse({
        keyword: clip(keyword, 300),
        searchVolume: Math.round(num(obj(item.keyword_info).search_volume)),
        difficulty: Math.min(100, Math.max(0, num(obj(item.keyword_properties).keyword_difficulty))),
        relatedKeywords: [...relatedKeywords].slice(0, 20),
      });
    },

    // DataForSEO fetches and parses the page, so this server never requests a third-party URL itself.
    async fetchCompetitorPage(url) {
      const result = await post("on_page/content_parsing/live", { url });
      const page = obj(arr(result.items)[0]?.page_content);

      // The parsed page is a tree of topics; collect headings and text wherever they sit.
      const headings: string[] = [];
      const texts: string[] = [];
      let title = "";
      const walk = (node: unknown) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== "object") return;
        const n = node as Json;
        if (typeof n.main_title === "string" && n.main_title && !title) title = n.main_title;
        if (typeof n.h_title === "string" && n.h_title) headings.push(n.h_title);
        if (typeof n.text === "string" && n.text) texts.push(n.text);
        for (const [key, value] of Object.entries(n)) {
          if (key !== "secondary_content") walk(value);
        }
      };
      walk(page);

      const text = texts.join("\n");
      return CompetitorPage.parse({
        url,
        title: clip(title || headings[0] || new URL(url).host, 300),
        headings: headings.slice(0, 40).map((h) => clip(h, 300)),
        wordCount: text.split(/\s+/).filter(Boolean).length,
        text: text.slice(0, 12_000),
      });
    },
  };
}
