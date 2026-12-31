import { describe, expect, it } from "vitest";
import { AdsRefused, AdsUnknown, createGoogleAdsApi, createPracticeGoogleAdsApi, createStubGoogleAdsApi, type AdsAccount } from "@/src/tools/google-ads";
import { buildOperations, isCountry, micros } from "@/src/ads/google/campaign";
import { beginConnection, chooseAccount, getConnection, removeConnection, savePracticeConnection, showAccountId } from "@/src/ads/google/connect";
import { authUrl, exchangeCode, GOOGLE_ADS_SCOPE, GoogleAdsAuthError } from "@/src/ads/google/oauth";
import { checkPlan, sendPlan, settleSend } from "@/src/ads/google/send";
import { finishPlan, keywordStep, loadPlanWithGroups, saveGroupText, seedStep, setPlanReview, writeStep } from "@/src/ads/run";
import type { Db } from "@/src/db/client";
import { saveProfile } from "@/src/reddit/profile";
import { createTestDeps, ORG, OTHER_ORG } from "./helpers";

const PROFILE = { productName: "Acme Builder", description: "Acme Builder turns a written idea into a working mobile app.", audience: "Founders", keywords: ["ai app builder"], competitors: [], subreddits: [] };
const USER = "00000000-0000-4000-8000-0000000000a1";
const KEY = Buffer.alloc(32, 7).toString("base64");
const CFG = { clientId: "client-id", clientSecret: "client-secret", redirectUri: "http://localhost:3000/connect/google-ads/callback" };
const acct = (id: string, name: string, extra: Partial<AdsAccount> = {}): AdsAccount => ({ id, name, currency: "USD", test: false, loginId: null, ...extra });
const who = { orgId: ORG, email: "ada@example.com" };
const SETTINGS = { country: "US", maxCpc: null } as const;
type Plan = NonNullable<Awaited<ReturnType<typeof loadPlanWithGroups>>>;
const load = (db: Db, planId: string, orgId = ORG) => db.withOrg(orgId, (tx) => loadPlanWithGroups(tx, planId)) as Promise<Plan>;
const approve = (db: Db, planId: string) => db.withOrg(ORG, (tx) => setPlanReview(tx, planId, "approved", "ada@example.com"));

/** A finished, approved plan and a connected account. */
async function ready(opts: { fail?: "refused" | "token" | "unknown"; failCheck?: boolean; connect?: boolean } = {}) {
  const t = await createTestDeps();
  await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, PROFILE));
  const [{ id: planId }] = await t.db.withOrg(ORG, (tx) =>
    tx.query<{ id: string }>(
      `insert into ad_plans (org_id, page_url, offer, conversion, daily_budget, campaign_name) values ($1, 'https://acme.test/builder', 'A tool that turns an idea into a mobile app', 'start a trial', 25.5, 'Markie - Search - acme.test') returning id`,
      [ORG],
    ),
  );
  const { db, model, seoData, limits, prices } = t.deps;
  const ctx = { db, model, seoData, limits, prices, orgId: ORG, planId };
  await seedStep(ctx);
  await keywordStep(ctx);
  await writeStep(ctx);
  await finishPlan(ctx, null);
  expect(await approve(t.db, planId)).toBe("ok");
  if (opts.connect !== false) await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, refreshToken: "refresh-secret", accounts: [acct("1234567890", "Acme Ads")] });
  const api = createStubGoogleAdsApi(opts);
  return { t, db: t.db, planId, api, send: { db: t.db, api, encryptionKey: KEY, dailySends: 2 } };
}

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
const TOKEN_OK: [string, number, unknown] = ["oauth2.googleapis.com/token", 200, { access_token: "short-lived" }];

describe("the Google Ads sign-in", () => {
  it("asks for the Ads permission only, with a refresh token and a state value", () => {
    const url = new URL(authUrl(CFG, "state-1"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe(GOOGLE_ADS_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("redirect_uri")).toBe(CFG.redirectUri);
    expect(url.toString()).not.toContain("client-secret");
  });

  it("keeps the refresh token only when the Ads permission was granted, and never puts a secret in an error", async () => {
    const ok = fakeFetch([["oauth2.googleapis.com/token", 200, { refresh_token: "r-1", scope: GOOGLE_ADS_SCOPE }]]);
    expect(await exchangeCode({ ...CFG, fetch: ok }, "code-1")).toEqual({ refreshToken: "r-1" });
    expect(ok.seen[0].body).toContain("grant_type=authorization_code");
    await expect(exchangeCode({ ...CFG, fetch: fakeFetch([["token", 200, { refresh_token: "r-1", scope: "openid" }]]) }, "c")).rejects.toMatchObject({ code: "missing_scope" });
    await expect(exchangeCode({ ...CFG, fetch: fakeFetch([["token", 200, { access_token: "a" }]]) }, "c")).rejects.toMatchObject({ code: "no_refresh_token" });
    const failed = await exchangeCode({ ...CFG, fetch: fakeFetch([["token", 400, { error: "invalid_grant", error_description: "Bad Request" }]]) }, "the-code").catch((e) => e);
    expect(failed).toBeInstanceOf(GoogleAdsAuthError);
    expect(failed.message).not.toMatch(/client-secret|the-code/);
    await expect(exchangeCode({ ...CFG, fetch: fakeFetch([]) }, "c")).rejects.toMatchObject({ code: "no_answer" });
  });
});

describe("the Google Ads client", () => {
  const customer = (c: object) => ({ results: [{ customer: c }] });

  it("lists the accounts a person can use: direct ones, and those under a manager", async () => {
    const f = fakeFetch([
      TOKEN_OK,
      ["customers:listAccessibleCustomers", 200, { resourceNames: ["customers/111", "customers/222", "customers/333", "customers/not-an-id"] }],
      ["customers/111/googleAds:search", 200, customer({ id: "111", descriptiveName: "  Acme   Ads ", currencyCode: "usd", testAccount: true, manager: false, status: "ENABLED" })],
      [
        "customers/222/googleAds:search",
        200,
        { results: [{ customer: { id: "222", manager: true }, customerClient: { id: "222", manager: true } }, { customerClient: { id: "444", descriptiveName: "Client", currencyCode: "EUR", status: "ENABLED" } }, { customerClient: { id: "555", status: "CANCELED" } }] },
      ],
      ["customers/333/googleAds:search", 403, { error: { details: [{ errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" }, message: "Test access only." }] }] } }],
    ]);
    const { accounts, blocked } = await createGoogleAdsApi({ ...CFG, fetch: f }, "v26").listAccounts("refresh-secret");
    expect(accounts).toEqual([acct("111", "Acme Ads", { test: true }), acct("444", "Client", { currency: "EUR", loginId: "222" })]);
    expect(blocked).toBe(1);
    const ads = f.seen.filter((r) => r.url.includes("googleads.googleapis.com"));
    expect(ads.every((r) => r.url.startsWith("https://googleads.googleapis.com/v26/") && r.headers.authorization === "Bearer short-lived")).toBe(true);
    // The sign-in travels in the token request's body and a header, never in an address.
    expect(f.seen.some((r) => /refresh-secret|short-lived/.test(r.url))).toBe(false);
    // The manager's clients are asked for as the manager.
    expect(ads.filter((r) => r.url.includes("customers/222/")).at(-1)?.headers["login-customer-id"]).toBe("222");
  });

  it("checks without creating, and reads the campaign Google created", async () => {
    const f = fakeFetch([TOKEN_OK, ["googleAds:mutate", 200, { mutateOperationResponses: [{ campaignBudgetResult: { resourceName: "customers/111/campaignBudgets/9" } }, { campaignResult: { resourceName: "customers/111/campaigns/42" } }] }]]);
    const api = createGoogleAdsApi({ ...CFG, fetch: f }, "v26");
    const args = { refreshToken: "r", customerId: "111", loginId: "222", operations: [{ campaignOperation: { create: { name: "x" } } }] };
    expect(await api.mutate({ ...args, validateOnly: true })).toEqual({ campaign: null });
    expect(await api.mutate({ ...args, validateOnly: false })).toEqual({ campaign: "customers/111/campaigns/42" });
    const sent = f.seen.filter((r) => r.url.endsWith("/v26/customers/111/googleAds:mutate"));
    expect(sent.map((r) => JSON.parse(r.body).validateOnly)).toEqual([true, false]);
    expect(JSON.parse(sent[1].body)).toMatchObject({ partialFailure: false, mutateOperations: args.operations });
    expect(sent[1].headers["login-customer-id"]).toBe("222");
    await expect(api.mutate({ ...args, customerId: "../x", validateOnly: false })).rejects.toBeInstanceOf(AdsRefused);
  });

  it("tells a clear no from no clear answer", async () => {
    const args = { refreshToken: "r", customerId: "111", loginId: null, operations: [], validateOnly: false };
    const failure = { error: { code: 400, message: "Request contains an invalid argument.", details: [{ errors: [{ errorCode: { campaignError: "DUPLICATE_CAMPAIGN_NAME" }, message: "A campaign with this name already exists." }] }] } };
    const refused = await createGoogleAdsApi({ ...CFG, fetch: fakeFetch([TOKEN_OK, ["mutate", 400, failure]]) }, "v26").mutate(args).catch((e) => e);
    expect(refused).toBeInstanceOf(AdsRefused);
    expect(refused).toMatchObject({ message: "A campaign with this name already exists.", reason: "DUPLICATE_CAMPAIGN_NAME", signInNeeded: false });
    // The sign-in is no longer accepted: by Google's token address, or by Google Ads itself.
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([["token", 400, { error: "invalid_grant" }]]) }, "v26").mutate(args)).rejects.toMatchObject({ signInNeeded: true });
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([TOKEN_OK, ["mutate", 401, {}]]) }, "v26").mutate(args)).rejects.toMatchObject({ signInNeeded: true });
    // No token at all means nothing was sent: safe to try again.
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([]) }, "v26").mutate(args)).rejects.toBeInstanceOf(AdsRefused);
    // Sent, but no clear answer.
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([TOKEN_OK]) }, "v26").mutate(args)).rejects.toBeInstanceOf(AdsUnknown);
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([TOKEN_OK, ["mutate", 503, {}]]) }, "v26").mutate(args)).rejects.toBeInstanceOf(AdsUnknown);
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([TOKEN_OK, ["mutate", 200, {}]]) }, "v26").mutate(args)).rejects.toBeInstanceOf(AdsUnknown);
    // A check creates nothing, so an unanswered check is a plain "try again".
    await expect(createGoogleAdsApi({ ...CFG, fetch: fakeFetch([TOKEN_OK]) }, "v26").mutate({ ...args, validateOnly: true })).rejects.toBeInstanceOf(AdsRefused);
  });

  it("makes no request at all in practice mode", async () => {
    const original = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => (asked++, new Response("{}"))) as typeof fetch;
    try {
      const api = createPracticeGoogleAdsApi();
      expect(await api.mutate({ refreshToken: "r", customerId: "practice", loginId: null, operations: [], validateOnly: false })).toEqual({ campaign: null });
      expect(await api.listAccounts("r")).toEqual({ accounts: [], blocked: 0 });
    } finally {
      globalThis.fetch = original;
    }
    expect(asked).toBe(0);
  });
});

describe("the campaign Markie asks Google to create", () => {
  it("is the stored plan, all of it paused, on Google Search only", async () => {
    const { db, planId } = await ready();
    const { plan, groups } = await load(db, planId);
    const ops = buildOperations(plan, groups, { customerId: "111", country: "GB", maxCpc: 2.5 });
    const of = (key: string) => ops.filter((o) => key in o).map((o) => o[key].create as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any

    expect(of("campaignBudgetOperation")).toEqual([{ resourceName: "customers/111/campaignBudgets/-1", name: `Markie - Search - acme.test budget ${planId.slice(0, 8)}`, amountMicros: "25500000", deliveryMethod: "STANDARD", explicitlyShared: false }]);
    const [campaign] = of("campaignOperation");
    expect(campaign).toMatchObject({
      resourceName: "customers/111/campaigns/-2",
      name: plan.campaign_name,
      status: "PAUSED",
      advertisingChannelType: "SEARCH",
      campaignBudget: "customers/111/campaignBudgets/-1",
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      targetSpend: { cpcBidCeilingMicros: "2500000" },
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
    });
    const criteria = of("campaignCriterionOperation");
    expect(criteria[0]).toEqual({ campaign: campaign.resourceName, location: { geoTargetConstant: "geoTargetConstants/2826" } });
    expect(criteria.slice(1).map((c) => [c.negative, c.keyword.text])).toEqual(plan.negatives.map((n) => [true, n]));

    const adGroups = of("adGroupOperation");
    expect(adGroups.map((g) => g.name)).toEqual(groups.map((g) => g.name));
    expect(new Set(adGroups.map((g) => g.resourceName)).size).toBe(groups.length);
    expect(of("adGroupCriterionOperation").map((k) => k.keyword.text)).toEqual(groups.flatMap((g) => g.keywords.map((k) => k.keyword)));
    expect(of("adGroupCriterionOperation").every((k) => k.keyword.matchType === "PHRASE")).toBe(true);
    const ads = of("adGroupAdOperation");
    expect(ads.map((a) => a.ad.responsiveSearchAd.headlines.map((h: { text: string }) => h.text))).toEqual(groups.map((g) => g.headlines));
    expect(ads.every((a) => a.ad.finalUrls.length === 1 && a.ad.finalUrls[0] === plan.page_url)).toBe(true);
    // Nothing Markie creates can start spending.
    for (const made of [...of("campaignOperation"), ...adGroups, ...of("adGroupCriterionOperation"), ...ads]) expect(made.status).toBe("PAUSED");
    // Every reference points at something created earlier in the same request.
    const made = new Set<string>();
    for (const op of ops) {
      const c = Object.values(op)[0].create as Record<string, string>;
      for (const ref of [c.campaignBudget, c.campaign, c.adGroup]) if (ref) expect(made.has(ref)).toBe(true);
      if (c.resourceName) made.add(c.resourceName);
    }
    // Without a ceiling, none is sent.
    expect(buildOperations(plan, groups, { customerId: "111", country: "US", maxCpc: null })[1].campaignOperation.create.targetSpend).toEqual({});
    expect(micros(0.07)).toBe("70000");
    expect([isCountry("US"), isCountry("XX"), isCountry("toString")]).toEqual([true, false, false]);
  });
});

describe("connecting a Google Ads account", () => {
  it("connects the only account, or lets the person choose, and never hands out the sign-in", async () => {
    const t = await createTestDeps();
    expect(await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, refreshToken: "refresh-secret", accounts: [acct("1234567890", "Acme Ads", { test: true })] })).toBe("connected");
    const one = await t.db.withOrg(ORG, getConnection);
    expect(one).toMatchObject({ state: "connected", accountId: "1234567890", accountName: "Acme Ads", currency: "USD", test: true, practice: false, invalid: false });
    expect(JSON.stringify(one)).not.toContain("refresh");
    expect(showAccountId("1234567890")).toBe("123-456-7890");
    // Stored encrypted, and invisible to another organisation.
    const [raw] = await t.db.withOrg(ORG, (tx) => tx.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_ads_connections`));
    expect(raw.refresh_token_enc).not.toContain("refresh-secret");
    expect(await t.db.withOrg(OTHER_ORG, getConnection)).toBeNull();

    expect(await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, refreshToken: "r2", accounts: [acct("111", "One"), acct("222", "Two", { loginId: "999" })] })).toBe("choose");
    expect(await t.db.withOrg(ORG, getConnection)).toEqual({ state: "choosing", choices: [{ id: "111", name: "One", currency: "USD", test: false }, { id: "222", name: "Two", currency: "USD", test: false }] });
    expect(await t.db.withOrg(ORG, (tx) => chooseAccount(tx, "333"))).toBe("not-found");
    expect(await t.db.withOrg(OTHER_ORG, (tx) => chooseAccount(tx, "222"))).toBe("not-found");
    expect(await t.db.withOrg(ORG, (tx) => chooseAccount(tx, "222"))).toBe("connected");
    expect(await t.db.withOrg(ORG, (tx) => tx.query(`select customer_id, login_customer_id, choices from google_ads_connections`))).toEqual([{ customer_id: "222", login_customer_id: "999", choices: [] }]);
  });

  it("forgets the sign-in on disconnect and asks Google to forget it too", async () => {
    const t = await createTestDeps();
    await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, refreshToken: "refresh-secret", accounts: [acct("111", "One")] });
    const f = fakeFetch([["oauth2.googleapis.com/revoke", 200, {}]]);
    await removeConnection(t.db, { ...CFG, fetch: f }, KEY, ORG);
    expect(await t.db.withOrg(ORG, getConnection)).toBeNull();
    expect(f.seen.map((r) => r.body)).toEqual(["token=refresh-secret"]);
    // A practice connection has nothing at Google to forget.
    await savePracticeConnection(t.db, KEY, { orgId: ORG, userId: USER });
    await removeConnection(t.db, { ...CFG, fetch: f }, KEY, ORG);
    expect(f.seen).toHaveLength(1);
  });
});

describe("sending a plan to Google Ads", () => {
  it("needs an approved plan and a passed check, then creates it once", async () => {
    const { db, planId, api, send } = await ready();
    // Not checked yet: nothing to send.
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(api.calls).toHaveLength(0);

    expect(await checkPlan(send, ORG, planId, { country: "GB", maxCpc: 3 })).toBe("ok");
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ validateOnly: true, customerId: "1234567890", refreshToken: "refresh-secret" });
    expect((await load(db, planId)).plan).toMatchObject({ country: "GB", max_cpc: "3.00", checked_customer: "1234567890", send_status: null });

    expect(await sendPlan(send, who, planId)).toBe("sent");
    expect(api.calls[1].validateOnly).toBe(false);
    // What was created is what was checked.
    expect(api.calls[1].operations).toEqual(api.calls[0].operations);
    expect((await load(db, planId)).plan).toMatchObject({ send_status: "sent", sent_via: "api", sent_by: "ada@example.com", remote_campaign: "customers/1234567890/campaigns/70002", remote_customer: "1234567890", remote_account_name: "Acme Ads" });

    // Once only: pressing again, or checking again, does nothing.
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("not-found");
    expect(api.calls).toHaveLength(2);
  });

  it("sends once when the same press arrives twice", async () => {
    const { planId, api, send } = await ready();
    await checkPlan(send, ORG, planId, SETTINGS);
    const outcomes = await Promise.all([sendPlan(send, who, planId), sendPlan(send, who, planId)]);
    expect(outcomes.sort()).toEqual(["not-ready", "sent"]);
    expect(api.calls.filter((c) => !c.validateOnly)).toHaveLength(1);
  });

  it("will not send a plan that changed after it was checked, or one that is not approved", async () => {
    const { db, planId, api, send } = await ready();
    await checkPlan(send, ORG, planId, SETTINGS);
    const { groups } = await load(db, planId);
    expect(await db.withOrg(ORG, (tx) => saveGroupText(tx, groups[0].id, { headlines: "Build Apps Faster\nIdea to App\nStart a Trial", descriptions: "Turn an idea into an app.\nStart a trial today." }))).toBe("ok");
    // The edit took the approval back.
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("not-found");
    // Approved again, the old check no longer counts.
    await approve(db, planId);
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("ok");
    expect(await sendPlan(send, who, planId)).toBe("sent");
    expect(api.calls.at(-1)!.operations.some((o) => JSON.stringify(o).includes("Idea to App"))).toBe(true);
  });

  it("will not send to a different account than the one that was checked", async () => {
    const { db, planId, api, send } = await ready();
    await checkPlan(send, ORG, planId, SETTINGS);
    await beginConnection(db, KEY, { orgId: ORG, userId: USER, refreshToken: "r2", accounts: [acct("999", "Other account")] });
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(api.calls.filter((c) => !c.validateOnly)).toHaveLength(0);
  });

  it("records Google's reason when the check fails, and creates nothing", async () => {
    const { db, planId, api, send } = await ready({ failCheck: true });
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("refused");
    expect((await load(db, planId)).plan).toMatchObject({ check_error: "The final URL is not reachable.", checked_at: null });
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(api.calls.every((c) => c.validateOnly)).toBe(true);
  });

  it("puts a refused campaign back, to be checked and sent again", async () => {
    const { db, planId, send } = await ready({ fail: "refused" });
    await checkPlan(send, ORG, planId, SETTINGS);
    expect(await sendPlan(send, who, planId)).toBe("refused");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: null, sent_via: null, send_error: "A campaign with this name already exists.", checked_at: null, remote_campaign: null });
    // A refusal does not use up the day's sends.
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("ok");
    expect(await sendPlan({ ...send, dailySends: 1 }, who, planId)).toBe("refused");
  });

  it("asks for a new sign-in when Google stops accepting it", async () => {
    const { db, planId, send } = await ready({ fail: "token" });
    await checkPlan(send, ORG, planId, SETTINGS);
    expect(await sendPlan(send, who, planId)).toBe("expired");
    expect(await db.withOrg(ORG, getConnection)).toMatchObject({ invalid: true });
    expect((await load(db, planId)).plan.send_status).toBeNull();
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("expired");
    expect(await sendPlan(send, who, planId)).toBe("expired");
  });

  it("never sends again after an unclear answer: a person settles it", async () => {
    const { db, planId, api, send } = await ready({ fail: "unknown" });
    await checkPlan(send, ORG, planId, SETTINGS);
    expect(await sendPlan(send, who, planId)).toBe("unconfirmed");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: "unconfirmed", send_error: "Google Ads did not answer.", remote_account_name: "Acme Ads" });
    expect(await sendPlan(send, who, planId)).toBe("not-ready");
    expect(await checkPlan(send, ORG, planId, SETTINGS)).toBe("not-found");
    expect(api.calls.filter((c) => !c.validateOnly)).toHaveLength(1);

    // Another organisation cannot settle it.
    expect(await db.withOrg(OTHER_ORG, (tx) => settleSend(tx, planId, "sent"))).toBe("not-found");
    // "It is not there": it may be checked and sent again.
    expect(await db.withOrg(ORG, (tx) => settleSend(tx, planId, "not-sent"))).toBe("ok");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: null, checked_at: null });
    expect(await db.withOrg(ORG, (tx) => settleSend(tx, planId, "sent"))).toBe("not-found");

    await checkPlan(send, ORG, planId, SETTINGS);
    await sendPlan(send, who, planId);
    // "It is in Google Ads": recorded as sent, without a campaign id.
    expect(await db.withOrg(ORG, (tx) => settleSend(tx, planId, "sent"))).toBe("ok");
    expect((await load(db, planId)).plan).toMatchObject({ send_status: "sent", remote_campaign: null });
  });

  it("stops at the daily number of sends", async () => {
    const { planId, api, send } = await ready();
    await checkPlan(send, ORG, planId, SETTINGS);
    expect(await sendPlan({ ...send, dailySends: 0 }, who, planId)).toBe("daily-cap");
    expect(api.calls.filter((c) => !c.validateOnly)).toHaveLength(0);
    expect(await sendPlan(send, who, planId)).toBe("sent");
  });

  it("keeps organisations apart, and needs a connection", async () => {
    const { planId, api, send } = await ready();
    await checkPlan(send, ORG, planId, SETTINGS);
    expect(await checkPlan(send, OTHER_ORG, planId, SETTINGS)).toBe("not-connected");
    expect(await sendPlan(send, { ...who, orgId: OTHER_ORG }, planId)).toBe("not-connected");
    expect(api.calls).toHaveLength(1);
    const alone = await ready({ connect: false });
    expect(await checkPlan(alone.send, ORG, alone.planId, SETTINGS)).toBe("not-connected");
  });

  it("keeps practice and real apart", async () => {
    // A real connection is not used in practice mode, and a practice one is not used for real.
    const real = await ready();
    expect(await checkPlan({ ...real.send, practice: true }, ORG, real.planId, SETTINGS)).toBe("not-connected");
    const pretend = await ready({ connect: false });
    await savePracticeConnection(pretend.db, KEY, { orgId: ORG, userId: USER });
    expect(await pretend.db.withOrg(ORG, getConnection)).toMatchObject({ practice: true, accountName: "Practice account" });
    expect(await checkPlan(pretend.send, ORG, pretend.planId, SETTINGS)).toBe("not-connected");

    const practice = { ...pretend.send, api: createPracticeGoogleAdsApi(), practice: true };
    expect(await checkPlan(practice, ORG, pretend.planId, SETTINGS)).toBe("ok");
    expect(await sendPlan(practice, who, pretend.planId)).toBe("sent");
    expect((await load(pretend.db, pretend.planId)).plan).toMatchObject({ send_status: "sent", sent_via: "practice", remote_campaign: null });
    expect(pretend.api.calls).toHaveLength(0);
  });
});
