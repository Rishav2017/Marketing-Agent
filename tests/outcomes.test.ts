import { describe, expect, it } from "vitest";
import type { Db } from "@/src/db/client";
import { attributeUrl, normalizeUrl } from "@/src/outcomes/attribute";
import { syncOutcomes } from "@/src/outcomes/backfill";
import { METRICS, toMinorUnits } from "@/src/outcomes/metrics";
import { outcomesFor, outcomeSummary, summarize, type OutcomeRow } from "@/src/outcomes/read";
import { collectSearchOutcomes } from "@/src/outcomes/search";
import { recordOutcomes } from "@/src/outcomes/store";
import { createRun, createTestDeps, ORG, OTHER_ORG } from "./helpers";

const WINDOW = { from: "2027-01-01", to: "2027-01-31" };
type Stored = { artifact_type: string; artifact_id: string; metric: string; dimension: string; day: string; source: string; value: number; currency: string | null; attribution: string; detail: { candidates?: string[] } };
const stored = (db: Db, orgId = ORG) =>
  db.withOrg(orgId, (tx) =>
    tx.query<Stored>(`select artifact_type, artifact_id, metric, dimension, to_char(day, 'YYYY-MM-DD') as day, source, value::float8 as value, currency, attribution, detail from outcomes order by metric, dimension, day, artifact_id`),
  );

/** A published article at an address. */
async function publish(db: Db, url: string, orgId = ORG, at = "2027-01-02T10:00:00Z") {
  const runId = await createRun(db, orgId);
  await db.withOrg(orgId, async (tx) => {
    const [o] = await tx.query<{ id: string }>(`insert into outbox (org_id, run_id, kind, idempotency_key, payload) values ($1, $2, 'cms.publish', $3, '{}') returning id`, [orgId, runId, `k-${runId}`]);
    await tx.query(`insert into publications (org_id, run_id, outbox_id, external_id, url, published_at) values ($1, $2, $3, 'ext', $4, $5)`, [orgId, runId, o.id, url, at]);
  });
  return runId;
}
/** One position check: keyword -> [position, address that ranked]. */
async function check(db: Db, at: string, found: Record<string, [number | null, string | null]>, orgId = ORG) {
  await db.withOrg(orgId, async (tx) => {
    const [c] = await tx.query<{ id: string }>(`insert into position_checks (org_id, status) values ($1, 'completed') returning id`, [orgId]);
    for (const [keyword, [position, url]] of Object.entries(found)) {
      const [k] = await tx.query<{ id: string }>(
        `insert into tracked_keywords (org_id, domain, keyword) values ($1, 'acme.com', $2) on conflict (org_id, domain, keyword) do update set keyword = excluded.keyword returning id`,
        [orgId, keyword],
      );
      await tx.query(`insert into keyword_positions (org_id, check_id, keyword_id, position, url, checked_at) values ($1, $2, $3, $4, $5, $6)`, [orgId, c.id, k.id, position, url, at]);
    }
  });
}
const sync = (db: Db, orgId = ORG) => db.withOrg(orgId, (tx) => syncOutcomes(tx, orgId));

describe("metrics and units", () => {
  it("every metric is either additive or a point reading, with one unit", () => {
    expect(Object.entries(METRICS).filter(([, m]) => m.kind === "point").map(([k]) => k)).toEqual(["rank", "search_position"]);
    expect(METRICS.ad_spend).toMatchObject({ kind: "additive", unit: "minor" });
    expect(Object.values(METRICS).filter((m) => m.unit === "minor")).toHaveLength(1);
  });
  it("money is minor units of a known currency, or not recorded", () => {
    expect(toMinorUnits("6.40", "USD")).toEqual({ value: 640, currency: "USD" });
    expect(toMinorUnits(640, "JPY")).toEqual({ value: 640, currency: "JPY" });
    expect(toMinorUnits("1.234", "KWD")).toEqual({ value: 1234, currency: "KWD" });
    expect(toMinorUnits("0.07", "USD")).toEqual({ value: 7, currency: "USD" });
    expect(toMinorUnits("6.40", null)).toBeNull();
    expect(toMinorUnits("6.40", "dollars")).toBeNull();
    expect(toMinorUnits("-1", "USD")).toBeNull();
  });
});

describe("attribution", () => {
  it("compares addresses in one form", () => {
    expect(normalizeUrl("HTTP://WWW.Acme.com/Blog/Post/?utm=1#top")).toBe("https://acme.com/Blog/Post");
    expect(normalizeUrl("https://acme.com")).toBe("https://acme.com");
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl(null)).toBeNull();
  });
  it("matches only when exactly one article is at the address", () => {
    const index = new Map([
      ["https://acme.com/a", ["run-1"]],
      ["https://acme.com/twice", ["run-2", "run-3"]],
    ]);
    expect(attributeUrl(index, "https://www.acme.com/a/")).toEqual({ attribution: "matched", artifactType: "article", artifactId: "run-1" });
    expect(attributeUrl(index, "https://acme.com/twice")).toEqual({ attribution: "ambiguous", candidates: ["run-2", "run-3"] });
    expect(attributeUrl(index, "https://acme.com/other")).toEqual({ attribution: "no_match" });
    expect(attributeUrl(index, null)).toEqual({ attribution: "no_match" });
  });

  it("gives a rank to its article, and keeps the ambiguous and the unmatched unattributed", async () => {
    const t = await createTestDeps();
    const one = await publish(t.db, "https://acme.com/guide");
    const twinA = await publish(t.db, "https://acme.com/twin");
    const twinB = await publish(t.db, "https://www.acme.com/twin/");
    await check(t.db, "2027-01-05T08:00:00Z", {
      "content brief": [8, "https://www.acme.com/guide/"],
      "twin topic": [12, "https://acme.com/twin"],
      "home page": [3, "https://acme.com/"],
      "no address": [40, null],
      "not ranking": [null, null],
    });
    const report = await sync(t.db);
    expect(report.unattributed).toBe(3);
    const ranks = (await stored(t.db)).filter((r) => r.metric === "rank");
    expect(ranks).toHaveLength(4); // "not ranking" has no position, so there is nothing to record
    const by = (keyword: string) => ranks.find((r) => r.dimension === keyword)!;
    expect(by("content brief")).toMatchObject({ artifact_type: "article", artifact_id: one, value: 8, attribution: "matched", source: "position_check", day: "2027-01-05" });
    // Two articles share the address: it is not given to either.
    expect(by("twin topic")).toMatchObject({ artifact_type: "unattributed", artifact_id: "url:https://acme.com/twin", attribution: "ambiguous" });
    expect([...by("twin topic").detail.candidates!].sort()).toEqual([twinA, twinB].sort());
    // No article at the address, or no address at all.
    expect(by("home page")).toMatchObject({ artifact_type: "unattributed", artifact_id: "url:https://acme.com", attribution: "no_match" });
    expect(by("no address")).toMatchObject({ artifact_type: "unattributed", attribution: "no_match" });
    expect(by("no address").artifact_id).toMatch(/^keyword:[0-9a-f-]{36}$/);
    // Neither twin was credited with the rank.
    for (const twin of [twinA, twinB]) expect((await t.db.withOrg(ORG, (tx) => outcomesFor(tx, "article", twin, WINDOW))).rows.map((r) => r.metric)).toEqual(["published"]);
  });
});

describe("backfill", () => {
  it("can be run again without adding or changing anything, and the last check of a day stands", async () => {
    const t = await createTestDeps();
    await publish(t.db, "https://acme.com/guide");
    await check(t.db, "2027-01-05T08:00:00Z", { "content brief": [14, "https://acme.com/guide"] });
    await check(t.db, "2027-01-05T20:00:00Z", { "content brief": [11, "https://acme.com/guide"] });
    await check(t.db, "2027-01-12T08:00:00Z", { "content brief": [8, "https://acme.com/guide"] });
    await sync(t.db);
    const first = await stored(t.db);
    await sync(t.db);
    await sync(t.db);
    expect(await stored(t.db)).toEqual(first);
    expect(first.filter((r) => r.metric === "rank").map((r) => [r.day, r.value])).toEqual([["2027-01-05", 11], ["2027-01-12", 8]]);
  });

  it("the database itself refuses a second row for the same measurement, and a wrongly shaped one", async () => {
    const t = await createTestDeps();
    const insert = (cols: string, vals: string) => t.db.withOrg(ORG, (tx) => tx.query(`insert into outcomes (org_id, ${cols}) values ($1, ${vals})`, [ORG]));
    const row = `'article', 'a1', 'search_clicks', '', '2027-01-05', 'search_console', 5`;
    await insert("artifact_type, artifact_id, metric, dimension, day, source, value", row);
    await expect(insert("artifact_type, artifact_id, metric, dimension, day, source, value", row)).rejects.toThrow(/duplicate|unique/i);
    // A different day, dimension or source is a different measurement.
    await insert("artifact_type, artifact_id, metric, dimension, day, source, value", row.replace("2027-01-05", "2027-01-06"));
    // Money needs a currency, and nothing else may carry one; "unattributed" must say why.
    await expect(insert("artifact_type, artifact_id, metric, day, source, value", `'ad_plan', 'p1', 'ad_spend', '2027-01-05', 'google_ads', 640`)).rejects.toThrow();
    await expect(insert("artifact_type, artifact_id, metric, day, source, value, currency", `'ad_plan', 'p1', 'ad_clicks', '2027-01-05', 'google_ads', 3, 'USD'`)).rejects.toThrow();
    await expect(insert("artifact_type, artifact_id, metric, day, source, value", `'unattributed', 'url:x', 'rank', '2027-01-05', 'position_check', 3`)).rejects.toThrow();
    // recordOutcomes replaces a measurement instead of adding one.
    const again = { target: { artifactType: "article" as const, artifactId: "a1" }, metric: "search_clicks" as const, day: "2027-01-05", source: "search_console" as const, value: 9 };
    await t.db.withOrg(ORG, (tx) => recordOutcomes(tx, ORG, [again, again]));
    expect((await stored(t.db)).filter((r) => r.day === "2027-01-05").map((r) => r.value)).toEqual([9]);
  });

  it("records real ad results in cents with their currency, and leaves practice results and unknown currencies out", async () => {
    const t = await createTestDeps();
    const plan = (network: string, customer: string, via: string) =>
      t.db.withOrg(ORG, async (tx) => {
        const [p] = await tx.query<{ id: string }>(
          `insert into ad_plans (org_id, status, page_url, offer, conversion, daily_budget, campaign_name, network, remote_customer, results_via) values ($1, 'completed', 'https://acme.com', 'An app builder', 'start a trial', 20, 'Markie', $2, $3, $4) returning id`,
          [ORG, network, customer, via],
        );
        await tx.query(`insert into ad_result_days (plan_id, org_id, day, impressions, clicks, spend) values ($1, $2, '2027-01-05', 1000, 19, 6.40), ($1, $2, '2027-01-06', 500, 4, 0.07)`, [p.id, ORG]);
        return p.id;
      });
    const real = await plan("google", "1234567890", "api");
    const practice = await plan("google", "1234567890", "practice");
    const unknown = await plan("meta", "act_999", "api");
    await t.db.withOrg(ORG, (tx) =>
      tx.query(`insert into google_ads_connections (org_id, customer_id, customer_name, currency, refresh_token_enc, connected_by) values ($1, '1234567890', 'Acme', 'USD', 'enc', $2)`, [ORG, "00000000-0000-4000-8000-0000000000a1"]),
    );
    const report = await sync(t.db);
    expect(report.skipped.moneyWithoutCurrency).toBe(2);
    const rows = await stored(t.db);
    expect(rows.filter((r) => r.artifact_id === practice)).toEqual([]);
    expect(rows.filter((r) => r.artifact_id === real && r.metric === "ad_spend").map((r) => [r.day, r.value, r.currency, r.source])).toEqual([
      ["2027-01-05", 640, "USD", "google_ads"],
      ["2027-01-06", 7, "USD", "google_ads"],
    ]);
    // The account's currency is not known: the counts are kept, the money is not guessed.
    expect(rows.filter((r) => r.artifact_id === unknown).map((r) => r.metric).sort()).toEqual(["ad_clicks", "ad_clicks", "ad_impressions", "ad_impressions"]);
  });

  it("counts a post that really went out, and not a practice one", async () => {
    const t = await createTestDeps();
    const ids = await t.db.withOrg(ORG, async (tx) => {
      const [b] = await tx.query<{ id: string }>(`insert into x_batches (org_id, tone, wanted) values ($1, 'punchy', 3) returning id`, [ORG]);
      const out: string[] = [];
      for (const [i, via] of (["api", "manual", "practice"] as const).entries()) {
        const [p] = await tx.query<{ id: string }>(
          `insert into x_posts (org_id, batch_id, position, tone, angle, body, original_body, status, posted_via, decided_at) values ($1, $2, $3, 'punchy', 'a', 'b', 'b', 'posted', $4, '2027-01-07T09:00:00Z') returning id`,
          [ORG, b.id, i + 1, via],
        );
        out.push(p.id);
      }
      return out;
    });
    await sync(t.db);
    const rows = (await stored(t.db)).filter((r) => r.artifact_type === "x_post");
    expect(rows.map((r) => r.artifact_id).sort()).toEqual([ids[0], ids[1]].sort());
    expect(rows.every((r) => r.metric === "published" && r.value === 1 && r.day === "2027-01-07")).toBe(true);
  });
});

describe("summaries", () => {
  const row = (over: Partial<OutcomeRow>): OutcomeRow => ({ id: crypto.randomUUID(), metric: "search_clicks", dimension: "", day: "2027-01-05", source: "search_console", value: 1, currency: null, ...over });

  it("totals what adds up, and the total is the sum of exactly the rows it cites", () => {
    const rows = [row({ day: "2027-01-05", value: 10 }), row({ day: "2027-01-06", value: 31 }), row({ metric: "search_impressions", value: 900 })];
    const [clicks, impressions] = summarize(rows);
    expect(clicks).toMatchObject({ kind: "additive", metric: "search_clicks", total: 41, days: 2, from: "2027-01-05", to: "2027-01-06" });
    expect(clicks.rowIds).toEqual([rows[0].id, rows[1].id]);
    expect(impressions).toMatchObject({ kind: "additive", total: 900 });
  });

  it("never totals or averages a rank or a position: first, latest, best and direction only", () => {
    const rows = [
      row({ metric: "rank", dimension: "content brief", day: "2027-01-05", value: 14 }),
      row({ metric: "rank", dimension: "content brief", day: "2027-01-12", value: 6 }),
      row({ metric: "rank", dimension: "content brief", day: "2027-01-19", value: 8 }),
      row({ metric: "rank", dimension: "other keyword", day: "2027-01-05", value: 40 }),
      row({ metric: "rank", dimension: "other keyword", day: "2027-01-19", value: 55 }),
      row({ metric: "search_position", day: "2027-01-05", value: 9.4 }),
    ];
    const summary = summarize(rows);
    for (const s of summary) expect(s).not.toHaveProperty("total");
    // One keyword's rank is never mixed with another's.
    expect(summary.find((s) => s.dimension === "content brief")).toMatchObject({ kind: "point", first: 14, latest: 8, best: 6, change: -6, improved: true, days: 3 });
    expect(summary.find((s) => s.dimension === "other keyword")).toMatchObject({ first: 40, latest: 55, best: 40, change: 15, improved: false });
    expect(summary.find((s) => s.metric === "search_position")).toMatchObject({ first: 9.4, latest: 9.4, change: 0, improved: null });
  });

  it("does not add money in two currencies together", () => {
    const summary = summarize([
      row({ metric: "ad_spend", value: 640, currency: "USD" }),
      row({ metric: "ad_spend", value: 100, currency: "USD", day: "2027-01-06" }),
      row({ metric: "ad_spend", value: 5000, currency: "JPY" }),
    ]);
    expect(summary.map((s) => [s.currency, s.kind === "additive" && s.total, s.unit])).toEqual([["JPY", 5000, "minor"], ["USD", 740, "minor"]]);
  });

  it("reads per artifact, keeps the unattributed apart, and shows another organisation nothing", async () => {
    const t = await createTestDeps();
    const guide = await publish(t.db, "https://acme.com/guide");
    await publish(t.db, "https://acme.com/twin");
    await publish(t.db, "https://acme.com/twin");
    await check(t.db, "2027-01-05T08:00:00Z", { "content brief": [14, "https://acme.com/guide"], "twin topic": [12, "https://acme.com/twin"] });
    await check(t.db, "2027-01-12T08:00:00Z", { "content brief": [8, "https://acme.com/guide"] });
    await sync(t.db);

    const one = await t.db.withOrg(ORG, (tx) => outcomesFor(tx, "article", guide, WINDOW));
    expect(one.summary.map((s) => s.metric)).toEqual(["published", "rank"]);
    expect(one.summary[1]).toMatchObject({ first: 14, latest: 8, improved: true });
    expect(one.summary[1].rowIds).toEqual(one.rows.filter((r) => r.metric === "rank").map((r) => r.id));
    // Outside the window: nothing.
    expect((await t.db.withOrg(ORG, (tx) => outcomesFor(tx, "article", guide, { from: "2026-01-01", to: "2026-01-31" }))).rows).toEqual([]);

    const all = await t.db.withOrg(ORG, (tx) => outcomeSummary(tx, WINDOW));
    expect(all.artifacts).toHaveLength(3);
    expect(all.unattributed).toHaveLength(1);
    expect(all.unattributed[0]).toMatchObject({ key: "url:https://acme.com/twin", attribution: "ambiguous" });
    expect(all.unattributed[0].candidates).toHaveLength(2);

    expect(await t.db.withOrg(OTHER_ORG, (tx) => outcomeSummary(tx, WINDOW))).toEqual({ artifacts: [], unattributed: [] });
    expect((await t.db.withOrg(OTHER_ORG, (tx) => outcomesFor(tx, "article", guide, WINDOW))).rows).toEqual([]);
    expect(await stored(t.db, OTHER_ORG)).toEqual([]);
  });
});

describe("search console and analytics", () => {
  it("stores each page's day under its article, and other pages unattributed; one site failing does not stop the rest", async () => {
    const t = await createTestDeps();
    const guide = await publish(t.db, "https://acme.com/blog/guide");
    await t.db.withOrg(ORG, (tx) =>
      tx.query(`insert into sites (org_id, domain, gsc_site_url, ga_property_id) values ($1, 'acme.com', 'sc-domain:acme.com', '123'), ($1, 'broken.com', 'sc-domain:broken.com', null), ($1, 'unlinked.com', null, null)`, [ORG]),
    );
    const asked: unknown[] = [];
    const readers = {
      async gsc(site: string, query: unknown) {
        asked.push([site, query]);
        if (site.includes("broken")) throw new Error("User does not have sufficient permission for site");
        return [
          { keys: ["2027-01-05", "https://www.acme.com/blog/guide/"], clicks: 4, impressions: 120, ctr: 0.03, position: 8.2 },
          { keys: ["2027-01-06", "https://acme.com/blog/guide"], clicks: 0, impressions: 0, ctr: 0, position: 0 },
          { keys: ["2027-01-05", "https://acme.com/pricing"], clicks: 9, impressions: 300, ctr: 0.03, position: 4.1 },
        ];
      },
      async ga(_property: string, req: unknown) {
        asked.push(["ga", req]);
        return [
          { dimensions: ["20270105", "/blog/guide/"], metrics: [7] },
          { dimensions: ["20270105", "/pricing?ref=x"], metrics: [20] },
          { dimensions: ["(other)", "(not set)"], metrics: [3] },
        ];
      },
    };
    const report = await t.db.withOrg(ORG, (tx) => collectSearchOutcomes(tx, ORG, readers, { from: "2027-01-01", to: "2027-01-07" }));
    expect(report.sites).toBe(2);
    expect(report.failed).toEqual(["broken.com: User does not have sufficient permission for site"]);
    expect(asked[0]).toEqual(["sc-domain:acme.com", { startDate: "2027-01-01", endDate: "2027-01-07", dimensions: ["date", "page"], rowLimit: 5000 }]);

    const { summary } = await t.db.withOrg(ORG, (tx) => outcomesFor(tx, "article", guide, WINDOW));
    const of = (metric: string) => summary.find((s) => s.metric === metric)!;
    expect(of("search_clicks")).toMatchObject({ kind: "additive", total: 4, days: 2 });
    expect(of("search_impressions")).toMatchObject({ total: 120 });
    // No position on the day the page was not shown at all.
    expect(of("search_position")).toMatchObject({ kind: "point", latest: 8.2, days: 1 });
    expect(of("sessions")).toMatchObject({ kind: "additive", total: 7 });

    const pricing = (await stored(t.db)).filter((r) => r.artifact_id === "url:https://acme.com/pricing");
    expect(pricing.map((r) => [r.metric, r.value, r.attribution]).sort()).toEqual([
      ["search_clicks", 9, "no_match"],
      ["search_impressions", 300, "no_match"],
      ["search_position", 4.1, "no_match"],
      ["sessions", 20, "no_match"],
    ]);
    // Reading again changes nothing.
    const before = await stored(t.db);
    await t.db.withOrg(ORG, (tx) => collectSearchOutcomes(tx, ORG, readers, { from: "2027-01-01", to: "2027-01-07" }));
    expect(await stored(t.db)).toEqual(before);
  });
});
