import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { AdsRefused, AdsUnknown } from "@/src/tools/google-ads";
import { createMetaAdsApi, createPracticeMetaAdsApi, createStubMetaAdsApi } from "@/src/tools/meta-ads";
import { adSetParams, campaignParams, minorUnits } from "@/src/ads/meta/campaign";
import { beginConnection, chooseAssets, getConnection, removeConnection, savePracticeConnection } from "@/src/ads/meta/connect";
import { authUrl, META_ADS_SCOPES } from "@/src/ads/meta/oauth";
import { loadMetaPlan, removeMetaAd, saveImage, saveMetaAd, setMetaReview, writeAdsStep } from "@/src/ads/meta/run";
import { checkMetaPlan, sendMetaPlan, settleMetaSend, type Progress } from "@/src/ads/meta/send";
import { finishPlan } from "@/src/ads/run";
import type { Db } from "@/src/db/client";
import { saveProfile } from "@/src/reddit/profile";
import { createTestDeps, ORG, OTHER_ORG } from "./helpers";

const PROFILE = { productName: "Acme Builder", description: "Acme Builder turns a written idea into a working mobile app.", audience: "Founders", keywords: ["ai app builder"], competitors: [], subreddits: [] };
const USER = "00000000-0000-4000-8000-0000000000a1";
const KEY = Buffer.alloc(32, 7).toString("base64");
const who = { orgId: ORG, email: "ada@example.com" };
const ACCOUNT = { id: "5550001", name: "Acme Ads", currency: "USD" };
const PAGE = { id: "7770001", name: "Acme Page" };

function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND", Buffer.alloc(0))]);
}
const load = async (db: Db, planId: string) => (await db.withOrg(ORG, (tx) => loadMetaPlan(tx, planId)))!;
const approve = (db: Db, planId: string) => db.withOrg(ORG, (tx) => setMetaReview(tx, planId, "approved", "ada@example.com"));

/** A written, approved Meta plan with an image, and a connected ad account and Page. */
async function ready(opts: { fail?: NonNullable<Parameters<typeof createStubMetaAdsApi>[0]>["fail"]; connect?: boolean; budget?: number } = {}) {
  const t = await createTestDeps();
  await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, PROFILE));
  const [{ id: planId }] = await t.db.withOrg(ORG, (tx) =>
    tx.query<{ id: string }>(
      `insert into ad_plans (org_id, network, page_url, offer, conversion, daily_budget, country, cta, campaign_name)
       values ($1, 'meta', 'https://acme.test/builder', 'A tool that turns an idea into a mobile app', 'start a trial', $2, 'GB', 'SIGN_UP', 'Markie - Meta - acme.test') returning id`,
      [ORG, opts.budget ?? 20.5],
    ),
  );
  const { db, model, limits, prices } = t.deps;
  const ctx = { db, model, limits, prices, orgId: ORG, planId };
  await writeAdsStep(ctx);
  await finishPlan(ctx, null);
  await db.withOrg(ORG, (tx) => saveImage(tx, ORG, planId, png(1440, 1800), "ada@example.com"));
  expect(await approve(db, planId)).toBe("ok");
  if (opts.connect !== false) await beginConnection(db, KEY, { orgId: ORG, userId: USER, token: "user-token-secret", accounts: [ACCOUNT], pages: [PAGE] });
  const api = createStubMetaAdsApi({ fail: opts.fail });
  return { db, planId, api, send: { db, api, encryptionKey: KEY, dailySends: 2 } };
}
const kinds = (api: ReturnType<typeof createStubMetaAdsApi>) => api.calls.map((c) => c.kind);
const FULL = ["campaigns", "adsets", "image", "adcreatives", "ads", "adcreatives", "ads", "adcreatives", "ads"];

/** A fetch that answers from a table of [address fragment, status, body] and records what was asked. */
function fakeFetch(routes: [string, number, unknown][]) {
  const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), body: String(init?.body ?? "") });
    const route = routes.find(([part]) => String(url).includes(part));
    if (!route) throw new Error("network down");
    return new Response(JSON.stringify(route[2]), { status: route[1] });
  }) as typeof fetch;
  return Object.assign(impl, { seen });
}

describe("the Meta ads sign-in and client", () => {
  it("asks for ads management and the Page list, with a state value", () => {
    const url = new URL(authUrl({ appId: "app-1", appSecret: "app-secret", redirectUri: "http://localhost:3000/connect/meta-ads/callback", version: "v27.0" }, "state-1"));
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(url.searchParams.get("scope")).toBe(META_ADS_SCOPES.join(","));
    expect(META_ADS_SCOPES).toEqual(["ads_management", "ads_read", "pages_show_list", "pages_read_engagement"]);
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.toString()).not.toContain("app-secret");
  });

  it("lists only active ad accounts and Pages the person may advertise for", async () => {
    const f = fakeFetch([
      ["me/adaccounts", 200, { data: [{ account_id: "111", name: " Acme  Ads ", currency: "usd", account_status: 1 }, { account_id: "222", name: "Closed", currency: "USD", account_status: 101 }, { account_id: "act_x", account_status: 1 }] }],
      ["me/accounts", 200, { data: [{ id: "901", name: "Acme Page", tasks: ["ADVERTISE", "CREATE_CONTENT"] }, { id: "902", name: "Read only", tasks: ["ANALYZE"] }, { id: "nope", name: "Bad id" }] }],
    ]);
    const api = createMetaAdsApi("v27.0", f);
    expect(await api.listAccounts("user-token-secret")).toEqual([{ id: "111", name: "Acme Ads", currency: "USD" }]);
    expect(await api.listPages("user-token-secret")).toEqual([{ id: "901", name: "Acme Page" }]);
    // The sign-in travels in a header, never in an address.
    expect(f.seen.every((r) => r.url.startsWith("https://graph.facebook.com/v27.0/me/") && !r.url.includes("user-token-secret") && r.headers.authorization === "Bearer user-token-secret")).toBe(true);
  });

  it("sends a create request as Meta documents it, with the idempotency key", async () => {
    const f = fakeFetch([["act_111/adimages", 200, { images: { "x.png": { hash: "ab".repeat(16), url: "https://x" } } }], ["act_111/", 200, { id: "4242" }]]);
    const api = createMetaAdsApi("v27.0", f);
    expect(await api.create("tok", "111", "adsets", { name: "Set", daily_budget: 2050, targeting: { geo_locations: { countries: ["GB"] } } }, "key-1")).toEqual({ id: "4242" });
    const sent = f.seen[0];
    expect(sent.url).toBe("https://graph.facebook.com/v27.0/act_111/adsets");
    expect(sent.headers["X-Client-Idempotent-Key"]).toBe("key-1");
    const body = new URLSearchParams(sent.body);
    expect([body.get("access_token"), body.get("daily_budget"), body.get("targeting")]).toEqual(["tok", "2050", '{"geo_locations":{"countries":["GB"]}}']);

    await api.validateCampaign("tok", "111", { name: "C" });
    expect(new URLSearchParams(f.seen[1].body).get("execution_options")).toBe('["validate_only"]');
    expect(f.seen[1].headers["X-Client-Idempotent-Key"]).toBeUndefined();

    expect(await api.uploadImage("tok", "111", { bytes: Buffer.from("img"), name: "x.png" })).toEqual({ hash: "ab".repeat(16) });
    expect(new URLSearchParams(f.seen[2].body).get("bytes")).toBe(Buffer.from("img").toString("base64"));
    await expect(api.create("tok", "act_111", "ads", {}, "k")).rejects.toBeInstanceOf(AdsRefused);
  });

  it("tells a clear no from no clear answer", async () => {
    const make = (routes: [string, number, unknown][]) => createMetaAdsApi("v27.0", fakeFetch(routes)).create("tok", "111", "campaigns", {}, "k");
    await expect(make([["campaigns", 400, { error: { message: "Invalid parameter", error_user_msg: "Your budget is too low.", code: 100 } }]])).rejects.toMatchObject({ message: "Your budget is too low.", signInNeeded: false, reason: "100" });
    await expect(make([["campaigns", 400, { error: { message: "Error validating access token", code: 190 } }]])).rejects.toMatchObject({ signInNeeded: true });
    // Held back for too many requests: a clear "not now", safe to try again.
    const limited = await make([["campaigns", 400, { error: { message: "User request limit reached", code: 17 } }]]).catch((e) => e);
    expect(limited).toBeInstanceOf(AdsRefused);
    expect(limited.message).toMatch(/limiting requests/);
    await expect(make([])).rejects.toBeInstanceOf(AdsUnknown);
    await expect(make([["campaigns", 502, {}]])).rejects.toBeInstanceOf(AdsUnknown);
    await expect(make([["campaigns", 200, { success: true }]])).rejects.toBeInstanceOf(AdsUnknown);
    // A check creates nothing, so an unanswered check is a plain "try again".
    await expect(createMetaAdsApi("v27.0", fakeFetch([])).validateCampaign("tok", "111", {})).rejects.toBeInstanceOf(AdsRefused);
  });

  it("makes no request at all in practice mode", async () => {
    const original = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => (asked++, new Response("{}"))) as typeof fetch;
    try {
      const api = createPracticeMetaAdsApi();
      await api.validateCampaign("t", "practice", {});
      await api.create("t", "practice", "campaigns", {}, "k");
      await api.uploadImage("t", "practice", { bytes: Buffer.from("x"), name: "x.png" });
    } finally {
      globalThis.fetch = original;
    }
    expect(asked).toBe(0);
  });
});

describe("connecting a Meta ad account", () => {
  it("connects when there is one of each, or lets the person choose, and never hands out the sign-in", async () => {
    const t = await createTestDeps();
    expect(await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, token: "user-token-secret", accounts: [ACCOUNT], pages: [PAGE] })).toBe("connected");
    const one = await t.db.withOrg(ORG, getConnection);
    expect(one).toMatchObject({ state: "connected", accountId: "5550001", currency: "USD", pageId: "7770001", pageName: "Acme Page", practice: false, invalid: false });
    expect(JSON.stringify(one)).not.toContain("token");
    const [raw] = await t.db.withOrg(ORG, (tx) => tx.query<{ token_enc: string }>(`select token_enc from meta_ads_connections`));
    expect(raw.token_enc).not.toContain("user-token-secret");
    expect(await t.db.withOrg(OTHER_ORG, getConnection)).toBeNull();

    const other = { id: "5550002", name: "Second", currency: "EUR" };
    expect(await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, token: "t2", accounts: [ACCOUNT, other], pages: [PAGE] })).toBe("choose");
    expect(await t.db.withOrg(ORG, getConnection)).toEqual({ state: "choosing", accounts: [ACCOUNT, other], pages: [PAGE] });
    expect(await t.db.withOrg(ORG, (tx) => chooseAssets(tx, "5550002", "000"))).toBe("not-found");
    expect(await t.db.withOrg(OTHER_ORG, (tx) => chooseAssets(tx, "5550002", PAGE.id))).toBe("not-found");
    expect(await t.db.withOrg(ORG, (tx) => chooseAssets(tx, "5550002", PAGE.id))).toBe("connected");
    expect(await t.db.withOrg(ORG, getConnection)).toMatchObject({ accountId: "5550002", currency: "EUR" });
    await t.db.withOrg(ORG, removeConnection);
    expect(await t.db.withOrg(ORG, getConnection)).toBeNull();
  });
});

describe("what Markie asks Meta to create", () => {
  it("is paused, for traffic, in the Facebook feed, with the budget in the currency's smallest unit", async () => {
    const { db, planId, api, send } = await ready();
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("sent");
    const { plan, ads } = await load(db, planId);
    const of = (kind: string) => api.calls.filter((c) => c.kind === kind).map((c) => c.params as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any

    expect(of("validate")).toEqual([campaignParams(plan)]);
    expect(of("campaigns")).toEqual([{ name: "Markie - Meta - acme.test", objective: "OUTCOME_TRAFFIC", status: "PAUSED", special_ad_categories: [], is_adset_budget_sharing_enabled: false }]);
    const [adset] = of("adsets");
    expect(adset).toMatchObject({ campaign_id: "9001", daily_budget: 2050, billing_event: "IMPRESSIONS", optimization_goal: "LINK_CLICKS", bid_strategy: "LOWEST_COST_WITHOUT_CAP", status: "PAUSED" });
    expect(adset.targeting).toEqual({ geo_locations: { countries: ["GB"] }, publisher_platforms: ["facebook"], facebook_positions: ["feed"], targeting_automation: { advantage_audience: 1 } });
    expect(of("image")).toEqual([{ name: `markie-${planId.slice(0, 8)}.png`, size: png(1440, 1800).length }]);
    expect(of("adcreatives").map((c) => c.object_story_spec)).toEqual(
      ads.map((a) => ({
        page_id: PAGE.id,
        link_data: { link: plan.page_url, message: a.primary_text, name: a.headline, ...(a.description ? { description: a.description } : {}), image_hash: "ab".repeat(16), call_to_action: { type: "SIGN_UP", value: { link: plan.page_url } } },
      })),
    );
    expect(of("ads").map((a) => [a.adset_id, a.status])).toEqual(ads.map(() => ["9002", "PAUSED"]));
    // Every request went to the connected account with the stored sign-in, and every create carried its own key.
    expect(api.calls.every((c) => c.accountId === ACCOUNT.id && c.token === "user-token-secret")).toBe(true);
    const keys = api.calls.filter((c) => c.key).map((c) => c.key!);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => /^[A-Za-z0-9_-]{1,128}$/.test(k))).toBe(true);

    expect([minorUnits(20, "USD"), minorUnits(20.5, "EUR"), minorUnits(3000, "JPY")]).toEqual([2000, 2050, 3000]);
    expect(adSetParams(plan, "1", "JPY").daily_budget).toBe(21);
  });
});

describe("creating a plan in Meta", () => {
  it("needs an approved plan and a passed check, then creates it once", async () => {
    const { db, planId, api, send } = await ready();
    expect(await sendMetaPlan(send, who, planId)).toBe("not-ready");
    expect(api.calls).toHaveLength(0);
    expect(await checkMetaPlan(send, ORG, planId)).toBe("ok");
    expect(kinds(api)).toEqual(["validate"]);

    expect(await sendMetaPlan(send, who, planId)).toBe("sent");
    expect(kinds(api).slice(1)).toEqual(FULL);
    const { plan } = await load(db, planId);
    expect(plan).toMatchObject({ send_status: "sent", sent_via: "api", sent_by: "ada@example.com", remote_campaign: "9001", remote_customer: ACCOUNT.id, remote_account_name: "Acme Ads" });
    expect(Object.values((plan.send_progress as Progress).ads).every((a) => a.creative && a.ad)).toBe(true);

    // Once only.
    expect(await sendMetaPlan(send, who, planId)).toBe("not-ready");
    expect(await checkMetaPlan(send, ORG, planId)).toBe("not-found");
    expect(api.calls).toHaveLength(1 + FULL.length);
  });

  it("creates once when the same press arrives twice", async () => {
    const { planId, api, send } = await ready();
    await checkMetaPlan(send, ORG, planId);
    const outcomes = await Promise.all([sendMetaPlan(send, who, planId), sendMetaPlan(send, who, planId)]);
    expect(outcomes.sort()).toEqual(["not-ready", "sent"]);
    expect(kinds(api).filter((k) => k === "campaigns")).toHaveLength(1);
  });

  it("puts the plan back when Meta refuses the first step: nothing was created", async () => {
    const { db, planId, send } = await ready({ fail: { at: "campaigns", how: "refused" } });
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("refused");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: null, send_progress: null, checked_at: null, send_error: "Your daily budget is below the minimum." });
  });

  it("stops part-way on a refusal, keeps what was made, and continues without making anything twice", async () => {
    const { db, planId, api, send } = await ready({ fail: { at: "adsets", how: "refused", times: 1 } });
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("stopped");
    const stopped = (await load(db, planId)).plan;
    expect(stopped).toMatchObject({ send_status: "stopped", send_error: "Your daily budget is below the minimum.", remote_campaign: null });
    expect(stopped.send_progress).toMatchObject({ campaign: "9001", tries: { adset: 1 } });
    expect((stopped.send_progress as Progress).adset).toBeUndefined();

    // The plan cannot change while Meta holds part of it.
    const { ads } = await load(db, planId);
    expect(await db.withOrg(ORG, (tx) => saveMetaAd(tx, ads[0].id, { primaryText: "New text that is long enough to be a real primary text.", headline: "New", description: "" }))).toBe("locked");
    expect(await db.withOrg(ORG, (tx) => removeMetaAd(tx, ads[0].id))).toBe("locked");
    expect(await db.withOrg(ORG, (tx) => saveImage(tx, ORG, planId, png(1080, 1350), "ada@example.com"))).toBe("locked");
    expect(await db.withOrg(ORG, (tx) => setMetaReview(tx, planId, "draft", "ada@example.com"))).toBe("locked");

    expect(await sendMetaPlan(send, who, planId)).toBe("sent");
    // The campaign was not created again; the refused step went out again under a new key.
    expect(kinds(api).filter((k) => k === "campaigns")).toHaveLength(1);
    const adsetKeys = api.calls.filter((c) => c.kind === "adsets").map((c) => c.key);
    expect(adsetKeys).toHaveLength(2);
    expect(adsetKeys[0]).not.toBe(adsetKeys[1]);
    expect((await load(db, planId)).plan).toMatchObject({ send_status: "sent", remote_campaign: "9001" });
  });

  it("repeats an unanswered step with the same key, so Meta returns what it already made", async () => {
    const { db, planId, api, send } = await ready({ fail: { at: "ads", how: "unknown", times: 1 } });
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("unconfirmed");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: "unconfirmed", send_error: "Meta did not answer." });
    expect(await sendMetaPlan(send, who, planId)).toBe("sent");
    const adKeys = api.calls.filter((c) => c.kind === "ads").map((c) => c.key);
    expect(adKeys[0]).toBe(adKeys[1]);
    // Three ads in the end, not four.
    expect(new Set(adKeys).size).toBe(3);
    expect(kinds(api).filter((k) => k === "adcreatives")).toHaveLength(3);
  });

  it("asks for a new sign-in when Meta stops accepting it, then continues", async () => {
    const { db, planId, send } = await ready({ fail: { at: "adcreatives", how: "token", times: 1 } });
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("expired");
    expect(await db.withOrg(ORG, getConnection)).toMatchObject({ invalid: true });
    expect((await load(db, planId)).plan.send_status).toBe("stopped");
    expect(await sendMetaPlan(send, who, planId)).toBe("expired");
    // Connected again to another account: this send belongs to the first one.
    await beginConnection(db, KEY, { orgId: ORG, userId: USER, token: "t2", accounts: [{ id: "999", name: "Other", currency: "USD" }], pages: [PAGE] });
    expect(await sendMetaPlan(send, who, planId)).toBe("not-ready");
    await beginConnection(db, KEY, { orgId: ORG, userId: USER, token: "t3", accounts: [ACCOUNT], pages: [PAGE] });
    expect(await sendMetaPlan(send, who, planId)).toBe("sent");
  });

  it("will not continue once Meta no longer remembers the send; a person settles it", async () => {
    const { db, planId, api, send } = await ready({ fail: { at: "ads", how: "unknown" } });
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("unconfirmed");
    const before = api.calls.length;
    const later = new Date(Date.now() + 7 * 86_400_000);
    expect(await sendMetaPlan(send, who, planId, later)).toBe("not-ready");
    expect(api.calls).toHaveLength(before);

    expect(await db.withOrg(OTHER_ORG, (tx) => settleMetaSend(tx, planId, "not-sent"))).toBe("not-found");
    expect(await db.withOrg(ORG, (tx) => settleMetaSend(tx, planId, "sent"))).toBe("ok");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: "sent", remote_campaign: "9001" });
  });

  it("lets a person give up on a stopped send, which frees the plan and deletes nothing in Meta", async () => {
    const { db, planId, api, send } = await ready({ fail: { at: "adsets", how: "refused" } });
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("stopped");
    const before = api.calls.length;
    expect(await db.withOrg(ORG, (tx) => settleMetaSend(tx, planId, "sent"))).toBe("not-found"); // a stopped send is not complete
    expect(await db.withOrg(ORG, (tx) => settleMetaSend(tx, planId, "not-sent"))).toBe("ok");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: null, send_progress: null, checked_at: null, review: "approved" });
    expect(api.calls).toHaveLength(before);
    // Free to edit again, and a new send starts afresh after a new check.
    expect(await db.withOrg(ORG, (tx) => setMetaReview(tx, planId, "draft", "ada@example.com"))).toBe("ok");
    expect(await sendMetaPlan(send, who, planId)).toBe("not-ready");
  });

  it("records Meta's reason when the check fails, and will not create a plan that changed after the check", async () => {
    const failing = await ready({ fail: { at: "validate", how: "refused" } });
    expect(await checkMetaPlan(failing.send, ORG, failing.planId)).toBe("refused");
    expect((await load(failing.db, failing.planId)).plan).toMatchObject({ check_error: "Your daily budget is below the minimum.", checked_at: null });
    expect(await sendMetaPlan(failing.send, who, failing.planId)).toBe("not-ready");

    const { db, planId, api, send } = await ready();
    await checkMetaPlan(send, ORG, planId);
    const { ads } = await load(db, planId);
    expect(await db.withOrg(ORG, (tx) => saveMetaAd(tx, ads[0].id, { primaryText: "A changed primary text that is long enough to keep for the ad.", headline: "Changed", description: "" }))).toBe("ok");
    expect(await sendMetaPlan(send, who, planId)).toBe("not-ready");
    await approve(db, planId);
    expect(await sendMetaPlan(send, who, planId)).toBe("not-ready"); // the old check no longer counts
    expect(await checkMetaPlan(send, ORG, planId)).toBe("ok");
    expect(await sendMetaPlan(send, who, planId)).toBe("sent");
    expect(JSON.stringify(api.calls.filter((c) => c.kind === "adcreatives")[0].params)).toContain("Changed");
  });

  it("stops at the daily number of sends, keeps organisations apart, and needs a connection", async () => {
    const { planId, api, send } = await ready();
    await checkMetaPlan(send, ORG, planId);
    expect(await sendMetaPlan({ ...send, dailySends: 0 }, who, planId)).toBe("daily-cap");
    expect(await sendMetaPlan(send, { ...who, orgId: OTHER_ORG }, planId)).toBe("not-connected");
    expect(kinds(api)).toEqual(["validate"]);
    const alone = await ready({ connect: false });
    expect(await checkMetaPlan(alone.send, ORG, alone.planId)).toBe("not-connected");
  });

  it("keeps practice and real apart", async () => {
    const real = await ready();
    expect(await checkMetaPlan({ ...real.send, practice: true }, ORG, real.planId)).toBe("not-connected");
    const pretend = await ready({ connect: false });
    await savePracticeConnection(pretend.db, KEY, { orgId: ORG, userId: USER });
    expect(await checkMetaPlan(pretend.send, ORG, pretend.planId)).toBe("not-connected");
    const practice = { ...pretend.send, api: createPracticeMetaAdsApi(), practice: true };
    expect(await checkMetaPlan(practice, ORG, pretend.planId)).toBe("ok");
    expect(await sendMetaPlan(practice, who, pretend.planId)).toBe("sent");
    expect((await load(pretend.db, pretend.planId)).plan).toMatchObject({ send_status: "sent", sent_via: "practice", remote_campaign: null });
    expect(pretend.api.calls).toHaveLength(0);
  });
});
