import { describe, expect, it } from "vitest";
import { CompetitorPage, KeywordData, SerpData } from "@/src/schemas";
import { createDataForSeoResearchTools } from "@/src/tools/dataforseo";

const ok = (result: unknown, cost = 0.002) => ({
  status_code: 20000,
  status_message: "Ok.",
  tasks: [{ status_code: 20000, status_message: "Ok.", cost, result: [result] }],
});

function setup(responses: Record<string, unknown>) {
  const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const costs: [string, number][] = [];
  const tools = createDataForSeoResearchTools({
    login: "me@example.com",
    password: "s3cret-pass",
    baseUrl: "https://api.dataforseo.com",
    locationCode: 2840,
    languageCode: "en",
    onCost: (endpoint, cost) => costs.push([endpoint, cost]),
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
      const key = Object.keys(responses).find((k) => url.includes(k))!;
      return new Response(JSON.stringify(responses[key]));
    }) as never,
  });
  return { tools, calls, costs };
}

describe("DataForSEO research tools", () => {
  it("maps organic SERP results and sends basic auth", async () => {
    const { tools, calls, costs } = setup({
      "serp/google/organic/live/regular": ok({
        items: [
          { type: "paid", url: "https://ad.example/" },
          { type: "organic", rank_group: 1, rank_absolute: 2, url: "https://a.example/x", title: "A", description: "about a" },
          { type: "people_also_ask" },
          { type: "organic", rank_group: 2, url: "https://b.example/y", title: "B".repeat(500), description: null },
          { type: "organic", rank_group: 3, url: "not a url", title: "bad" },
        ],
      }),
    });
    const serp = await tools.searchSerp("ai mobile app builder");

    expect(SerpData.safeParse(serp).success).toBe(true);
    expect(serp.results.map((r) => [r.position, r.url])).toEqual([
      [1, "https://a.example/x"],
      [2, "https://b.example/y"],
    ]);
    expect(serp.results[1].title.length).toBe(300);
    expect(calls[0].url).toBe("https://api.dataforseo.com/v3/serp/google/organic/live/regular");
    expect(calls[0].headers.authorization).toBe("Basic " + Buffer.from("me@example.com:s3cret-pass").toString("base64"));
    expect(calls[0].body).toEqual([{ keyword: "ai mobile app builder", location_code: 2840, language_code: "en", depth: 10, resolve_goto_urls: true }]);
    expect(costs).toEqual([["serp/google/organic/live/regular", 0.002]]);
  });

  it("combines keyword overview and related keywords", async () => {
    const { tools } = setup({
      keyword_overview: ok({
        items: [{ keyword: "ai app builder", keyword_info: { search_volume: 5400 }, keyword_properties: { keyword_difficulty: 41 } }],
      }),
      related_keywords: ok({
        items: [
          { keyword_data: { keyword: "ai app builder" }, related_keywords: ["no code app builder", "app maker"] },
          { keyword_data: { keyword: "app maker" }, related_keywords: null },
        ],
      }),
    });
    const data = await tools.getKeywordData("ai app builder");
    expect(KeywordData.safeParse(data).success).toBe(true);
    expect(data).toMatchObject({ searchVolume: 5400, difficulty: 41 });
    expect(data.relatedKeywords).toEqual(["no code app builder", "app maker"]);
  });

  it("treats missing keyword numbers as zero instead of failing", async () => {
    const { tools } = setup({
      keyword_overview: ok({ items: [{ keyword: "x", keyword_info: { search_volume: null }, keyword_properties: null }] }),
      related_keywords: ok({ items: null }),
    });
    expect(await tools.getKeywordData("x")).toMatchObject({ searchVolume: 0, difficulty: 0, relatedKeywords: [] });
  });

  it("flattens a parsed page into title, headings and capped text", async () => {
    const { tools } = setup({
      content_parsing: ok({
        items: [
          {
            page_content: {
              main_topic: [
                { h_title: "What it is", main_title: "The Guide", level: 1, primary_content: [{ text: "First para." }, { text: "Second para." }] },
                { h_title: "How it works", level: 2, primary_content: [{ text: "x ".repeat(10_000) }] },
              ],
              secondary_topic: [{ h_title: "Related", primary_content: [{ text: "Sidebar." }] }],
              footer: { secondary_content: [{ text: "Footer junk" }] },
            },
          },
        ],
      }),
    });
    const page = await tools.fetchCompetitorPage("https://a.example/guide");
    expect(CompetitorPage.safeParse(page).success).toBe(true);
    expect(page.title).toBe("The Guide");
    expect(page.headings).toEqual(["What it is", "How it works", "Related"]);
    expect(page.text.startsWith("First para.\nSecond para.")).toBe(true);
    expect(page.text.length).toBe(12_000);
    expect(page.text).not.toContain("Footer junk");
    expect(page.wordCount).toBeGreaterThan(10_000);
  });

  it("reports API errors without leaking credentials", async () => {
    const { tools } = setup({
      "serp/": { status_code: 40100, status_message: "You are not authorized to access this resource.", tasks: null },
    });
    const err = (await tools.searchSerp("x").catch((e) => e)) as Error;
    expect(err.message).toMatch(/40100.*not authorized/);
    expect(err.message).not.toContain("s3cret-pass");
    expect(err.message).not.toContain(Buffer.from("me@example.com:s3cret-pass").toString("base64"));
  });

  it("reports a failed task inside a successful envelope", async () => {
    const { tools } = setup({
      content_parsing: { status_code: 20000, tasks: [{ status_code: 40501, status_message: "Invalid Field: 'url'.", result: null }] },
    });
    await expect(tools.fetchCompetitorPage("https://a.example/")).rejects.toThrow(/40501.*Invalid Field/);
  });
});

// Calls the real API (costs a few cents, or nothing on the sandbox base URL).
// Run with: MARKIE_LIVE_DATAFORSEO=1 node --env-file=.env.local node_modules/vitest/vitest.mjs run tests/dataforseo.test.ts -t live
describe.skipIf(!process.env.MARKIE_LIVE_DATAFORSEO)("DataForSEO, live", () => {
  it("returns real SERP, keyword and page data", { timeout: 400_000 }, async () => {
    const costs: [string, number][] = [];
    const tools = createDataForSeoResearchTools({
      login: process.env.DATAFORSEO_LOGIN!,
      password: process.env.DATAFORSEO_PASSWORD!,
      baseUrl: process.env.DATAFORSEO_BASE_URL ?? "https://api.dataforseo.com",
      locationCode: 2840,
      languageCode: "en",
      onCost: (e, c) => costs.push([e, c]),
    });
    const serp = await tools.searchSerp("ai mobile app builder");
    const keyword = await tools.getKeywordData("ai mobile app builder");
    const page = await tools.fetchCompetitorPage(serp.results[0].url);
    const summary = {
      serp: serp.results.slice(0, 3).map((r) => `${r.position} ${r.url}`),
      keyword: { ...keyword, relatedKeywords: keyword.relatedKeywords.slice(0, 5) },
      page: { title: page.title, headings: page.headings.slice(0, 5), wordCount: page.wordCount },
      costs,
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    expect(serp.results.length).toBeGreaterThan(0);
    expect(page.wordCount).toBeGreaterThan(0);
  });
});
