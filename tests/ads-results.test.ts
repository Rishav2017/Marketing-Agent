import { describe, expect, it } from "vitest";
import { AdsRefused, AdsUnknown, createGoogleAdsApi, createPracticeGoogleAdsApi, createStubGoogleAdsApi } from "@/src/tools/google-ads";
import { beginConnection as connectGoogle, savePracticeConnection as practiceGoogle } from "@/src/ads/google/connect";
import { googleQueries, refreshGoogleResults } from "@/src/ads/google/results";
import { createMetaAdsApi, createPracticeMetaAdsApi, createStubMetaAdsApi } from "@/src/tools/meta-ads";
import { beginConnection as connectMeta, savePracticeConnection as practiceMeta } from "@/src/ads/meta/connect";
import { refreshMetaResults } from "@/src/ads/meta/results";
import { ENOUGH, loadResults, num, practiceReading, resultNotes, windowOf, WINDOW_DAYS, type Part } from "@/src/ads/results";
import { PLAN_COLUMNS, type PlanRow } from "@/src/ads/run";
import type { Db } from "@/src/db/client";
import { createTestDeps, ORG, OTHER_ORG } from "./helpers";

const USER = "00000000-0000-4000-8000-0000000000a1";
const KEY = Buffer.alloc(32, 7).toString("base64");
const NOW = new Date("2026-12-30T12:00:00Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const plan = async (db: Db, planId: string) => (await db.withOrg(ORG, (tx) => tx.query<PlanRow>(`select ${PLAN_COLUMNS} from ad_plans where id = $1`, [planId])))[0];
const results = (db: Db, planId: string, orgId = ORG) => db.withOrg(orgId, (tx) => loadResults(tx, planId));

/** A plan already created in Google Ads, with its account connected. */
async function googlePlan(opts: Parameters<typeof createStubGoogleAdsApi>[0] & { via?: "api" | "practice"; status?: string } = {}) {
  const { db } = await createTestDeps();
  const via = opts.via ?? "api";
  const [{ id: planId }] = await db.withOrg(ORG, (tx) =>
    tx.query<{ id: string }>(
      `insert into ad_plans (org_id, page_url, offer, conversion, daily_budget, campaign_name, status, review, send_status, sent_via, sent_at, remote_campaign, remote_customer)
       values ($1, 'https://acme.test/', 'An app builder', 'start a trial', 20, 'Markie - Search', 'completed', 'approved', $2, $3, now(), $4, $5) returning id`,
      [ORG, opts.status ?? "sent", via, via === "api" ? "customers/1234567890/campaigns/777" : null, via === "api" ? "1234567890" : "practice"],
    ),
  );
  await db.withOrg(ORG, (tx) =>
    tx.query(`insert into ad_groups (org_id, plan_id, position, name, keywords) values ($1, $2, 1, 'Builders', $3::text::jsonb)`, [ORG, planId, JSON.stringify([{ keyword: "ai app builder" }, { keyword: "no code app" }])]),
  );
  if (via === "api") await connectGoogle(db, KEY, { orgId: ORG, userId: USER, refreshToken: "refresh-secret", accounts: [{ id: "1234567890", name: "Acme Ads", currency: "USD", test: false, loginId: "999" }] });
  else await practiceGoogle(db, KEY, { orgId: ORG, userId: USER });
  const api = createStubGoogleAdsApi(opts);
  return { db, planId, api, ctx: { db, api, encryptionKey: KEY, dailySends: 5, practice: via === "practice" } };
}

const m = (impressions: number, clicks: number, costMicros: number) => ({ metrics: { impressions: String(impressions), clicks: String(clicks), costMicros: String(costMicros) } });
/** Google Ads answers, by which resource the query reads. */
const googleRows = (status = "ENABLED") => (query: string) => {
  if (query.includes("FROM keyword_view"))
    return [
      { adGroup: { id: "11" }, adGroupCriterion: { criterionId: "501", keyword: { text: "ai app  builder" } }, ...m(900, 40, 30_000_000) },
      { adGroup: { id: "11" }, adGroupCriterion: { criterionId: "502", keyword: { text: "no code app" } }, ...m(600, 0, 0) },
      { adGroup: { id: "x" }, adGroupCriterion: { criterionId: "503" }, ...m(1, 1, 1) },
    ];
  if (query.includes("FROM ad_group")) return [{ adGroup: { id: "11", name: "Builders" }, ...m(1500, 40, 30_000_000) }];
  if (query.includes("segments.date,"))
    return [
      { segments: { date: "2026-12-29" }, ...m(1000, 30, 22_500_000) },
      { segments: { date: "2026-12-30" }, ...m(500, 10, 7_500_000) },
      { segments: { date: "not a date" }, ...m(9, 9, 9) },
    ];
  return [{ campaign: { id: "777", status, primaryStatus: "ELIGIBLE" } }];
};

describe("the numbers themselves", () => {
  it("asks for the last 30 days, today included", () => {
    const w = windowOf(NOW);
    expect([w.since, w.until, w.days.length]).toEqual(["2026-12-01", "2026-12-30", WINDOW_DAYS]);
  });

  it("reads counts that arrive as strings and treats anything else as nothing", () => {
    expect([num("12"), num("5339.5"), num(7), num("-3"), num("1e9"), num(null), num("abc"), num({})]).toEqual([12, 5339.5, 7, 0, 0, 0, 0, 0]);
  });

  it("puts only a campaign number and dates into a Google Ads query", () => {
    const q = googleQueries("777", "2026-12-01", "2026-12-30");
    expect(q.days).toBe("SELECT segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros FROM campaign WHERE campaign.id = 777 AND segments.date BETWEEN '2026-12-01' AND '2026-12-30'");
    expect(q.status).not.toContain("segments");
    expect(() => googleQueries("777 OR 1=1", "2026-12-01", "2026-12-30")).toThrow();
    expect(() => googleQueries("777", "2026-12-01' OR '", "2026-12-30")).toThrow();
  });

  it("says nothing about a part until it has been shown enough", () => {
    const part = (label: string, impressions: number, clicks: number, kind: Part["kind"] = "ad"): Part => ({ kind, ref: label, label, impressions, clicks, spend: clicks });
    const days = [{ day: "2026-12-30", impressions: 2000, clicks: 50, spend: 40 }];
    expect(resultNotes({ state: "running", days, parts: [part("A", 40, 0), part("B", 60, 6)] })).toEqual(["Too little data yet to compare the parts of this campaign."]);
    const notes = resultNotes({ state: "running", days, parts: [part("A", 1000, 60), part("B", 1000, 20), part("C", ENOUGH.shownNoClicks, 0)] });
    expect(notes).toEqual(["The variation “C” was shown 300 times with no clicks.", "The variation “A” is clicked 6.0% of the times it is shown, against 2.0% for “B”."]);
    // A small lead is not reported.
    expect(resultNotes({ state: "running", days, parts: [part("A", 1000, 30), part("B", 1000, 20)] })).toEqual([]);
    expect(resultNotes({ state: "running", days: [], parts: [] })[0]).toMatch(/switched on but has not been shown/);
    expect(resultNotes({ state: "paused", days: [], parts: [] })).toEqual([]);
  });

  it("makes the same practice numbers every time, from nothing but the plan", () => {
    const days = windowOf(NOW).days;
    const parts = [{ kind: "ad" as const, ref: "a", label: "Variation 1" }, { kind: "ad" as const, ref: "b", label: "Variation 2" }];
    const one = practiceReading("7bb4496d-1ac8-4b55-a5c3-88743928362e", days, parts);
    expect(one).toEqual(practiceReading("7bb4496d-1ac8-4b55-a5c3-88743928362e", days, parts));
    expect(one.days).toHaveLength(WINDOW_DAYS);
    expect(one.days.every((d) => d.clicks <= d.impressions && d.spend >= 0)).toBe(true);
    expect(one.parts.map((p) => p.label)).toEqual(["Variation 1", "Variation 2"]);
  });
});

describe("reading results from Google Ads", () => {
  it("reads status, days and parts with four read-only queries, and stores them", async () => {
    const { db, planId, api, ctx } = await googlePlan({ rows: googleRows() });
    expect(await refreshGoogleResults(ctx, ORG, planId, NOW)).toBe("ok");
    expect(api.queries).toHaveLength(4);
    expect(api.queries.every((q) => q.customerId === "1234567890" && q.loginId === "999" && q.refreshToken === "refresh-secret" && q.query.includes("campaign.id = 777"))).toBe(true);
    expect(api.calls).toHaveLength(0); // nothing was changed in the account

    expect(await plan(db, planId)).toMatchObject({ results_state: "running", results_detail: "eligible", results_error: null, results_via: "api" });
    const stored = await results(db, planId);
    // Every day of the window is there; the ones Google left out are zeros. Cost is in whole currency.
    expect(stored.days).toHaveLength(WINDOW_DAYS);
    expect(stored.days.slice(-2)).toEqual([
      { day: "2026-12-29", impressions: 1000, clicks: 30, spend: 22.5 },
      { day: "2026-12-30", impressions: 500, clicks: 10, spend: 7.5 },
    ]);
    expect(stored.days[0]).toEqual({ day: "2026-12-01", impressions: 0, clicks: 0, spend: 0 });
    expect(stored.parts).toEqual([
      { kind: "group", ref: "11", label: "Builders", impressions: 1500, clicks: 40, spend: 30 },
      { kind: "keyword", ref: "11~501", label: "ai app builder", impressions: 900, clicks: 40, spend: 30 },
      { kind: "keyword", ref: "11~502", label: "no code app", impressions: 600, clicks: 0, spend: 0 },
    ]);
    expect(await results(db, planId, OTHER_ORG)).toEqual({ days: [], parts: [] });
  });

  it("reads at most once every 15 minutes, and replaces the numbers on the next read", async () => {
    const { db, planId, api, ctx } = await googlePlan({ rows: googleRows("PAUSED") });
    expect(await refreshGoogleResults(ctx, ORG, planId, NOW)).toBe("ok");
    expect(await refreshGoogleResults(ctx, ORG, planId, later(14))).toBe("too-soon");
    expect(api.queries).toHaveLength(4);
    expect((await plan(db, planId)).results_state).toBe("paused");
    expect(await refreshGoogleResults(ctx, ORG, planId, later(15))).toBe("ok");
    expect((await results(db, planId)).parts).toHaveLength(3);
  });

  it("stops reading when the campaign is no longer in the account", async () => {
    for (const rows of [() => [], googleRows("REMOVED")]) {
      const { db, planId, api, ctx } = await googlePlan({ rows });
      expect(await refreshGoogleResults(ctx, ORG, planId, NOW)).toBe("ok");
      expect(api.queries).toHaveLength(1);
      expect((await plan(db, planId)).results_state).toBe("removed");
    }
  });

  it("keeps the last good numbers when a read fails, says why, and may be tried again at once", async () => {
    const { db, planId, ctx } = await googlePlan({ rows: googleRows() });
    await refreshGoogleResults(ctx, ORG, planId, NOW);
    const failing = (fail: "refused" | "unknown" | "token") => ({ ...ctx, api: createStubGoogleAdsApi({ fail }) });

    expect(await refreshGoogleResults(failing("refused"), ORG, planId, later(20))).toBe("refused");
    expect(await plan(db, planId)).toMatchObject({ results_error: "The caller does not have permission.", results_state: "running" });
    expect((await results(db, planId)).parts).toHaveLength(3);
    expect(await refreshGoogleResults(failing("unknown"), ORG, planId, later(21))).toBe("no-answer");
    expect(await refreshGoogleResults(ctx, ORG, planId, later(22))).toBe("ok");
    expect((await plan(db, planId)).results_error).toBeNull();

    expect(await refreshGoogleResults(failing("token"), ORG, planId, later(40))).toBe("expired");
    expect(await refreshGoogleResults(ctx, ORG, planId, later(41))).toBe("expired"); // the sign-in has to be renewed first
  });

  it("reads only sent plans, only for their organisation, and only from the account they are in", async () => {
    const unsent = await googlePlan({ rows: googleRows(), status: "unconfirmed" });
    expect(await refreshGoogleResults(unsent.ctx, ORG, unsent.planId, NOW)).toBe("not-found");
    const { db, planId, api, ctx } = await googlePlan({ rows: googleRows() });
    expect(await refreshGoogleResults(ctx, OTHER_ORG, planId, NOW)).toBe("not-found");
    await connectGoogle(db, KEY, { orgId: ORG, userId: USER, refreshToken: "r2", accounts: [{ id: "5550000000", name: "Other", currency: "USD", test: false, loginId: null }] });
    expect(await refreshGoogleResults(ctx, ORG, planId, NOW)).toBe("other-account");
    expect(api.queries).toHaveLength(0);
  });

  it("gives a practice send made-up numbers marked as practice, and a real send never", async () => {
    const pretend = await googlePlan({ via: "practice" });
    const practice = { ...pretend.ctx, api: createPracticeGoogleAdsApi() };
    expect(await refreshGoogleResults(practice, ORG, pretend.planId, NOW)).toBe("ok");
    expect(await plan(pretend.db, pretend.planId)).toMatchObject({ results_via: "practice", results_state: "running" });
    const stored = await results(pretend.db, pretend.planId);
    expect(stored.parts.map((p) => p.label).sort()).toEqual(["Builders", "ai app builder", "no code app"]);
    // Outside practice mode a practice send has nothing to read.
    expect(await refreshGoogleResults({ ...pretend.ctx, practice: false }, ORG, pretend.planId, later(30))).toBe("not-connected");
    const real = await googlePlan({ rows: googleRows() });
    expect(await refreshGoogleResults({ ...real.ctx, practice: true }, ORG, real.planId, NOW)).toBe("not-connected");
    expect(real.api.queries).toHaveLength(0);
  });

  it("sends a report as a read to Google's search address", async () => {
    const seen: { url: string; body: string }[] = [];
    const doFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify(String(url).includes("oauth2") ? { access_token: "short" } : { results: [{ campaign: { status: "PAUSED" } }] }), { status: 200 });
    }) as typeof fetch;
    const api = createGoogleAdsApi({ clientId: "c", clientSecret: "s", redirectUri: "http://localhost:3000/x", fetch: doFetch }, "v26");
    expect(await api.search({ refreshToken: "r", customerId: "1234567890", loginId: null, query: "SELECT campaign.id FROM campaign" })).toEqual([{ campaign: { status: "PAUSED" } }]);
    const sent = seen.find((r) => r.url.includes("googleads"))!;
    expect(sent.url).toBe("https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search");
    expect(JSON.parse(sent.body)).toEqual({ query: "SELECT campaign.id FROM campaign" });
    await expect(api.search({ refreshToken: "r", customerId: "12/../3", loginId: null, query: "x" })).rejects.toBeInstanceOf(AdsRefused);
  });
});

/** A plan already created in Meta, with its ad account connected. */
async function metaPlan(read?: NonNullable<Parameters<typeof createStubMetaAdsApi>[0]>["read"], via: "api" | "practice" = "api") {
  const { db } = await createTestDeps();
  const [{ id: planId }] = await db.withOrg(ORG, (tx) =>
    tx.query<{ id: string }>(
      `insert into ad_plans (org_id, network, page_url, offer, conversion, daily_budget, campaign_name, status, review, send_status, sent_via, sent_at, remote_campaign, remote_customer)
       values ($1, 'meta', 'https://acme.test/', 'An app builder', 'start a trial', 20, 'Markie - Meta', 'completed', 'approved', 'sent', $2, now(), $3, $4) returning id`,
      [ORG, via, via === "api" ? "9001" : null, via === "api" ? "5550001" : "practice"],
    ),
  );
  const ads = await db.withOrg(ORG, (tx) =>
    tx.query<{ id: string }>(
      `insert into meta_ads (org_id, plan_id, position, primary_text, headline) select $1, $2, n, 'Primary text number ' || n, 'Headline ' || n from generate_series(1, 2) n returning id`,
      [ORG, planId],
    ),
  );
  await db.withOrg(ORG, (tx) =>
    tx.query(`update ad_plans set send_progress = $2::text::jsonb where id = $1`, [planId, JSON.stringify({ attempt: "a", tries: {}, campaign: "9001", ads: { [ads[0].id]: { creative: "1", ad: "801" }, [ads[1].id]: { creative: "2", ad: "802" } } })]),
  );
  if (via === "api") await connectMeta(db, KEY, { orgId: ORG, userId: USER, token: "user-token-secret", accounts: [{ id: "5550001", name: "Acme Ads", currency: "USD" }], pages: [{ id: "7770001", name: "Acme Page" }] });
  else await practiceMeta(db, KEY, { orgId: ORG, userId: USER });
  const api = createStubMetaAdsApi({ read });
  return { db, planId, api, ctx: { db, api, encryptionKey: KEY, dailySends: 5, practice: via === "practice" } };
}

const metaAnswers = (status = "ACTIVE", ads = ["ACTIVE", "ACTIVE"]) => (path: string, params: Record<string, string>) => {
  if (path === "9001") return { effective_status: status, id: "9001" };
  if (path === "9001/ads") return { data: ads.map((effective_status, i) => ({ id: `80${i + 1}`, effective_status })) };
  if (params.level === "ad")
    return { data: [{ ad_id: "801", spend: "12.40", impressions: "900", inline_link_clicks: "31" }, { ad_id: "802", spend: "3.10", impressions: "700" }, { ad_id: "899", spend: "1", impressions: "10", inline_link_clicks: "1" }] };
  return { data: [{ date_start: "2026-12-30", date_stop: "2026-12-30", spend: "15.5", impressions: "1600", inline_link_clicks: "31" }] };
};

describe("reading results from Meta", () => {
  it("reads status, review and numbers with four reads, and names each ad as Markie knows it", async () => {
    const { db, planId, api, ctx } = await metaPlan(metaAnswers("ACTIVE", ["ACTIVE", "PENDING_REVIEW"]));
    expect(await refreshMetaResults(ctx, ORG, planId, NOW)).toBe("ok");
    expect(api.reads.map((r) => r.path)).toEqual(["9001", "9001/ads", "9001/insights", "9001/insights"]);
    expect(api.reads.every((r) => r.token === "user-token-secret")).toBe(true);
    expect(api.reads[2].params).toMatchObject({ fields: "spend,impressions,inline_link_clicks", time_increment: "1", time_range: '{"since":"2026-12-01","until":"2026-12-30"}' });
    expect(api.calls).toHaveLength(0); // nothing was created or changed

    expect(await plan(db, planId)).toMatchObject({ results_state: "running", results_detail: "1 of 2 ads still in Meta’s review", results_via: "api" });
    const stored = await results(db, planId);
    expect(stored.days).toHaveLength(WINDOW_DAYS);
    expect(stored.days.at(-1)).toEqual({ day: "2026-12-30", impressions: 1600, clicks: 31, spend: 15.5 });
    expect(stored.parts).toEqual([
      { kind: "ad", ref: "801", label: "Variation 1", impressions: 900, clicks: 31, spend: 12.4 },
      // Meta leaves out a count that is zero.
      { kind: "ad", ref: "802", label: "Variation 2", impressions: 700, clicks: 0, spend: 3.1 },
      { kind: "ad", ref: "899", label: "Ad 899", impressions: 10, clicks: 1, spend: 1 },
    ]);
  });

  it("reports a rejected ad, a paused campaign, and one that is gone", async () => {
    const rejected = await metaPlan(metaAnswers("ACTIVE", ["DISAPPROVED", "ACTIVE"]));
    await refreshMetaResults(rejected.ctx, ORG, rejected.planId, NOW);
    expect(await plan(rejected.db, rejected.planId)).toMatchObject({ results_state: "issues", results_detail: "1 of 2 ads rejected by Meta" });

    const paused = await metaPlan(metaAnswers("PAUSED", ["CAMPAIGN_PAUSED", "CAMPAIGN_PAUSED"]));
    await refreshMetaResults(paused.ctx, ORG, paused.planId, NOW);
    expect(await plan(paused.db, paused.planId)).toMatchObject({ results_state: "paused", results_detail: null });

    for (const read of [metaAnswers("DELETED"), () => { throw new AdsRefused("Unsupported get request. Object does not exist.", false, "100"); }]) {
      const gone = await metaPlan(read);
      expect(await refreshMetaResults(gone.ctx, ORG, gone.planId, NOW)).toBe("ok");
      expect(gone.api.reads).toHaveLength(1);
      expect((await plan(gone.db, gone.planId)).results_state).toBe("removed");
    }
  }, 60_000);

  it("keeps what it has when Meta refuses, limits or does not answer", async () => {
    let mode: "ok" | "limit" | "down" | "token" = "ok";
    const answers = metaAnswers();
    const { db, planId, ctx } = await metaPlan((path, params) => {
      if (mode === "limit") throw new AdsRefused("Meta is limiting requests for this ad account right now. Wait a few minutes, then continue.", false, "17");
      if (mode === "down") throw new AdsUnknown("Meta did not answer.");
      if (mode === "token") throw new AdsRefused("Error validating access token.", true, "190");
      return answers(path, params);
    });
    await refreshMetaResults(ctx, ORG, planId, NOW);
    mode = "limit";
    expect(await refreshMetaResults(ctx, ORG, planId, later(20))).toBe("refused");
    expect((await plan(db, planId)).results_error).toMatch(/limiting requests/);
    expect((await results(db, planId)).parts).toHaveLength(3);
    mode = "down";
    expect(await refreshMetaResults(ctx, ORG, planId, later(21))).toBe("no-answer");
    mode = "token";
    expect(await refreshMetaResults(ctx, ORG, planId, later(22))).toBe("expired");
    mode = "ok";
    expect(await refreshMetaResults(ctx, ORG, planId, later(23))).toBe("expired");
  });

  it("gives a practice send made-up numbers and makes no request", async () => {
    const { db, planId, api, ctx } = await metaPlan(undefined, "practice");
    expect(await refreshMetaResults({ ...ctx, api: createPracticeMetaAdsApi() }, ORG, planId, NOW)).toBe("ok");
    expect(api.reads).toHaveLength(0);
    expect(await plan(db, planId)).toMatchObject({ results_via: "practice" });
    expect((await results(db, planId)).parts.map((p) => p.label).sort()).toEqual(["Variation 1", "Variation 2"]);
  });

  it("only reads a campaign, its ads or its insights, with the sign-in in a header", async () => {
    const seen: { url: string; auth: string }[] = [];
    const doFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), auth: (init?.headers as Record<string, string>)?.authorization ?? "" });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;
    const api = createMetaAdsApi("v27.0", doFetch);
    await api.get("tok", "9001/insights", { level: "ad" });
    expect(seen).toEqual([{ url: "https://graph.facebook.com/v27.0/9001/insights?level=ad", auth: "Bearer tok" }]);
    for (const path of ["me", "9001/adsets", "act_1/campaigns", "9001/../me", "https://evil.test"]) await expect(api.get("tok", path, {})).rejects.toBeInstanceOf(AdsRefused);
    expect(seen).toHaveLength(1);
  });
});
