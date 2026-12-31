import { describe, expect, it } from "vitest";
import { FacebookInput, facebookPosts } from "@/src/capabilities/facebook-posts";
import { validateCapability } from "@/src/capability";
import type { Db } from "@/src/db/client";
import { createFacebookApi, createPracticeFacebookApi, createStubFacebookApi } from "@/src/tools/facebook";
import { FACEBOOK } from "@/src/facebook/channel";
import { authUrl, exchangeCode, FacebookAuthError, listPages, PRACTICE_PAGE_NAME } from "@/src/facebook/oauth";
import { beginConnection, choosePage, getConnection, publishPost, removeConnection, savePracticeConnection } from "@/src/facebook/publish";
import { LINKEDIN } from "@/src/linkedin/channel";
import { saveProfile } from "@/src/reddit/profile";
import { checkPost } from "@/src/social/checks";
import { PostRejected, PostUnknown } from "@/src/social/publish";
import { beginBatch, draftNext, finishBatch, postLinkUrl, rewritePost, saveEdit, setPostStatus } from "@/src/social/run";
import { createTestDeps, ORG, OTHER_ORG } from "./helpers";

const PROFILE = {
  productName: "Acme Builder",
  description: "Acme Builder turns a written idea into a working mobile app. Used by 1,200 teams.",
  audience: "Founders without a mobile team",
  keywords: ["ai app builder"],
  competitors: [],
  subreddits: [],
};
const USER = "00000000-0000-4000-8000-0000000000a1";
const KEY = Buffer.alloc(32, 7).toString("base64");
const who = (orgId = ORG) => ({ orgId, userId: USER, email: "ada@example.com" });
type T = Awaited<ReturnType<typeof createTestDeps>>;

const seedProfile = (db: Db, orgId = ORG) => db.withOrg(orgId, (tx) => saveProfile(tx, orgId, PROFILE));
const newBatch = async (db: Db, opts: { wanted?: number; topic?: string | null; adaptFrom?: string | null; orgId?: string } = {}) =>
  (
    await db.withOrg(opts.orgId ?? ORG, (tx) =>
      tx.query<{ id: string }>(`insert into facebook_batches (org_id, tone, topic, wanted, adapt_from) values ($1, 'warm', $2, $3, $4) returning id`, [
        opts.orgId ?? ORG,
        opts.topic ?? null,
        opts.wanted ?? 2,
        opts.adaptFrom ?? null,
      ]),
    )
  )[0].id;
type Post = { id: string; position: number; angle: string; body: string; tone: string; checks: string[]; status: string; post_url: string | null; remote_id: string | null; posted_via: string | null; publish_error: string | null };
const posts = (db: Db, orgId = ORG) => db.withOrg(orgId, (tx) => tx.query<Post>(`select * from facebook_posts order by created_at, position`));

/** What the workflow does, without the workflow runtime. */
async function runBatch(t: T, batchId: string, orgId = ORG) {
  const { db, model, limits, prices } = t.deps;
  const ctx = { db, model, limits, prices, orgId, batchId, channel: FACEBOOK };
  const wanted = await beginBatch(ctx);
  for (let position = 1; position <= wanted; position++) await draftNext(ctx, position);
  return finishBatch(ctx, null);
}
const page = (id: string, name: string) => ({ id, name, token: `page-token-${id}` });
/** A seeded organisation with approved posts and a connected Page. */
async function ready(opts: { fail?: "rejected" | "token" | "unknown"; approve?: number } = {}) {
  const t = await createTestDeps();
  await seedProfile(t.db);
  await runBatch(t, await newBatch(t.db, { wanted: opts.approve ?? 2 }));
  const all = await posts(t.db);
  await t.db.withOrg(ORG, async (tx) => {
    for (const p of all) expect(await setPostStatus(tx, FACEBOOK, p.id, "approved", "ada@example.com")).toBe("ok");
  });
  await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, userToken: "user-token", pages: [page("111", "Acme Page")] });
  const api = createStubFacebookApi({ fail: opts.fail });
  return { t, ids: all.map((p) => p.id), api, ctx: { db: t.db, api, encryptionKey: KEY, dailyPosts: 3 } };
}

describe("the Facebook capability", () => {
  it("conforms to the contract, has its own tones and nothing to post with", () => {
    expect(validateCapability(facebookPosts)).toEqual([]);
    expect(facebookPosts.id).toBe("facebook-posts");
    expect(facebookPosts.entity).toBe("facebook_batches");
    expect(facebookPosts.requiredTools).toEqual(["model"]);
    expect(FacebookInput.parse({})).toEqual({ count: 3, tone: "warm" });
    expect(FacebookInput.safeParse({ tone: "thought_leader" }).success).toBe(false);
    expect(FacebookInput.parse({ adaptFrom: "  a post  " })).toMatchObject({ adaptFrom: "a post" });
    // The writer's instructions are Facebook's own, with the shared rule against invented figures.
    expect(FACEBOOK.system).toContain("[node:facebook]");
    expect(FACEBOOK.system).toContain("Do not invent numbers");
    expect(FACEBOOK.system).not.toContain("LinkedIn post for");
  });
});

describe("drafting Facebook posts", () => {
  it("writes each post as a draft in facebook_posts, charged to the batch, and leaves LinkedIn alone", async () => {
    const t = await createTestDeps();
    await seedProfile(t.db);
    const batchId = await newBatch(t.db, { wanted: 2, topic: "onboarding" });
    expect(await runBatch(t, batchId)).toEqual({ written: 2 });
    const all = await posts(t.db);
    expect(all.map((p) => [p.position, p.status, p.tone])).toEqual([
      [1, "draft", "warm"],
      [2, "draft", "warm"],
    ]);
    expect(all[0].body).toContain("onboarding");
    const [counts] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ ledger: number; linkedin: number }>(
        `select (select count(*) from node_runs where facebook_batch_id = $1)::int as ledger, (select count(*) from linkedin_posts)::int as linkedin`,
        [batchId],
      ),
    );
    expect(counts).toEqual({ ledger: 2, linkedin: 0 });
    expect(t.cms.publishCalls).toBe(0);
  });

  it("flags a figure the organisation never gave, and a rewrite uses Facebook's tones", async () => {
    const t = await createTestDeps();
    await seedProfile(t.db);
    await runBatch(t, await newBatch(t.db, { wanted: 1, topic: "STAT speed" }));
    const [post] = await posts(t.db);
    expect(post.checks.join(" ")).toContain("40%");
    const { db, model, limits, prices } = t.deps;
    expect(await rewritePost({ db, model, limits, prices, orgId: ORG, channel: FACEBOOK }, post.id, "playful")).toBe("ok");
    expect((await posts(t.db))[0].tone).toBe("playful");
    const source = { product: { name: "A", description: "B", audience: "C" }, articles: [], voice: "" };
    expect(checkPost(FACEBOOK, "x".repeat(5001), source)[0]).toContain("Longer than Facebook allows");
  });

  it("rewords a post from another network into one draft", async () => {
    const t = await createTestDeps();
    await seedProfile(t.db);
    const batchId = await newBatch(t.db, { wanted: 1, adaptFrom: "A long LinkedIn post about why onboarding matters." });
    expect(await runBatch(t, batchId)).toEqual({ written: 1 });
    const [post] = await posts(t.db);
    expect(post.angle).toBe("Adapted for facebook");
    expect(post.body).toContain("A long LinkedIn post about why onboarding");
    expect(post.status).toBe("draft");
  });

  it("keeps an edit within Markie's length, and accepts only a Facebook link for a post marked by hand", async () => {
    const t = await createTestDeps();
    await seedProfile(t.db);
    await runBatch(t, await newBatch(t.db, { wanted: 1 }));
    const [post] = await posts(t.db);
    await t.db.withOrg(ORG, async (tx) => {
      expect(await saveEdit(tx, FACEBOOK, post.id, "x".repeat(5001))).toBe("invalid");
      expect(await saveEdit(tx, FACEBOOK, post.id, "Our own words, with enough of them to be a real post for the Page.")).toBe("ok");
      expect(await setPostStatus(tx, FACEBOOK, post.id, "approved", "ada@example.com")).toBe("ok");
      expect(await setPostStatus(tx, FACEBOOK, post.id, "posted", "ada@example.com", "https://www.linkedin.com/posts/x")).toBe("post-link");
      expect(await setPostStatus(tx, FACEBOOK, post.id, "posted", "ada@example.com", "https://www.facebook.com/111/posts/222?ref=x")).toBe("ok");
    });
    expect((await posts(t.db))[0]).toMatchObject({ status: "posted", post_url: "https://www.facebook.com/111/posts/222", posted_via: "manual" });
    expect(postLinkUrl(FACEBOOK, "https://facebook.com.evil.example/x")).toBeNull();
    expect(postLinkUrl(LINKEDIN, "https://www.facebook.com/x")).toBeNull();
  });

  it("another organisation sees none of it", async () => {
    const t = await createTestDeps();
    await seedProfile(t.db);
    await runBatch(t, await newBatch(t.db, { wanted: 1 }));
    await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, userToken: "u", pages: [page("111", "Acme Page")] });
    expect(await posts(t.db, OTHER_ORG)).toEqual([]);
    expect(await t.db.withOrg(OTHER_ORG, (tx) => getConnection(tx))).toBeNull();
  });
});

describe("connecting Facebook", () => {
  const cfg = { appId: "app-1", appSecret: "shh-secret", redirectUri: "http://localhost:3000/connect/facebook/callback", version: "v27.0" };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("asks only to list Pages and post to them", () => {
    const url = new URL(authUrl(cfg, "state-1"));
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "app-1", redirect_uri: cfg.redirectUri, state: "state-1", response_type: "code", scope: "pages_show_list,pages_read_engagement,pages_manage_posts",
    });
    expect(url.toString()).not.toContain("shh-secret");
  });

  it("swaps the code for a long-lived token and lists the Pages the person can post to", async () => {
    const calls: URL[] = [];
    const fetcher = (async (raw: string) => {
      const url = new URL(raw);
      calls.push(url);
      if (url.pathname.endsWith("/me/accounts")) {
        return json({
          data: [
            { id: "111", name: "  Acme Page ", access_token: "pt-111", tasks: ["CREATE_CONTENT", "MANAGE"] },
            { id: "222", name: "Read only", access_token: "pt-222", tasks: ["ANALYZE"] },
            { id: "not a page", name: "Bad id", access_token: "pt-x" },
            { id: "333", name: "No token" },
          ],
        });
      }
      return json({ access_token: url.searchParams.get("grant_type") ? "long-token" : "short-token", token_type: "bearer", expires_in: 5183944 });
    }) as typeof fetch;
    const { userToken } = await exchangeCode({ ...cfg, fetch: fetcher }, "the-code");
    expect(userToken).toBe("long-token");
    expect(calls[0].origin + calls[0].pathname).toBe("https://graph.facebook.com/v27.0/oauth/access_token");
    expect(Object.fromEntries(calls[0].searchParams)).toEqual({ client_id: "app-1", client_secret: "shh-secret", redirect_uri: cfg.redirectUri, code: "the-code" });
    expect(Object.fromEntries(calls[1].searchParams)).toEqual({ grant_type: "fb_exchange_token", client_id: "app-1", client_secret: "shh-secret", fb_exchange_token: "short-token" });
    expect(await listPages({ ...cfg, fetch: fetcher }, userToken)).toEqual([{ id: "111", name: "Acme Page", token: "pt-111" }]);
    expect(calls[2].searchParams.get("access_token")).toBe("long-token");
  });

  it("a failed exchange says why without the secret", async () => {
    const failing = { ...cfg, fetch: (async () => json({ error: { message: "This authorization code has been used.", code: 100 } }, 400)) as typeof fetch };
    const err = await exchangeCode(failing, "c").catch((e) => e);
    expect(err).toBeInstanceOf(FacebookAuthError);
    expect(err.code).toBe("exchange_failed");
    expect(String(err.message)).toContain("has been used");
    expect(String(err.message)).not.toContain("shh-secret");
    const silent = { ...cfg, fetch: (async () => { throw new Error(`fetch failed for https://x/?client_secret=shh-secret`); }) as typeof fetch };
    expect(String((await exchangeCode(silent, "c").catch((e) => e)).message)).not.toContain("shh-secret");
  });

  it("one Page is connected at once, with its token encrypted and never handed out", async () => {
    const t = await createTestDeps();
    expect(await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, userToken: "user-token", pages: [page("111", "Acme Page")] })).toBe("connected");
    const [row] = await t.db.withOrg(ORG, (tx) => tx.query<{ page_token_enc: string; user_token_enc: string | null }>(`select page_token_enc, user_token_enc from facebook_connections`));
    expect(row.page_token_enc).not.toContain("page-token-111");
    expect(row.user_token_enc).toBeNull();
    const conn = await t.db.withOrg(ORG, (tx) => getConnection(tx));
    expect(conn).toMatchObject({ state: "connected", pageName: "Acme Page", practice: false, invalid: false });
    expect(JSON.stringify(conn)).not.toContain("token");
    await t.db.withOrg(ORG, (tx) => removeConnection(tx));
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx))).toBeNull();
  });

  it("several Pages wait for a choice; only the chosen Page's token is kept", async () => {
    const t = await createTestDeps();
    const pages = [page("111", "Acme Page"), page("222", "Acme Outlet")];
    expect(await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, userToken: "user-token", pages })).toBe("choose");
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx))).toEqual({ state: "choosing", choices: [{ id: "111", name: "Acme Page" }, { id: "222", name: "Acme Outlet" }] });
    const [pending] = await t.db.withOrg(ORG, (tx) => tx.query<{ choices: unknown; user_token_enc: string }>(`select choices, user_token_enc from facebook_connections`));
    expect(JSON.stringify(pending.choices)).not.toContain("page-token");
    expect(pending.user_token_enc).not.toContain("user-token");

    const seen: string[] = [];
    const cfgWith = { ...cfg, fetch: (async (raw: string) => {
      seen.push(new URL(raw).searchParams.get("access_token") ?? "");
      return json({ data: pages.map((p) => ({ id: p.id, name: p.name, access_token: `fresh-${p.id}`, tasks: ["CREATE_CONTENT"] })) });
    }) as typeof fetch };
    // A Page that was not offered cannot be chosen, and nothing is asked of Facebook for it.
    expect(await choosePage(t.db, cfgWith, KEY, who(), "999")).toBe("not-found");
    expect(await choosePage(t.db, cfgWith, KEY, who(OTHER_ORG), "222")).toBe("not-found");
    expect(seen).toEqual([]);
    expect(await choosePage(t.db, cfgWith, KEY, who(), "222")).toBe("connected");
    expect(seen).toEqual(["user-token"]);
    const [row] = await t.db.withOrg(ORG, (tx) => tx.query<{ page_id: string; user_token_enc: string | null; choices: unknown[] }>(`select page_id, user_token_enc, choices from facebook_connections`));
    expect(row).toEqual({ page_id: "222", user_token_enc: null, choices: [] });
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx))).toMatchObject({ state: "connected", pageName: "Acme Outlet" });
  });
});

describe("posting to the Facebook Page", () => {
  it("posts exactly the approved text, once, to the connected Page", async () => {
    const { t, ids, api, ctx } = await ready();
    const before = (await posts(t.db))[0];
    expect(await publishPost(ctx, who(), ids[0])).toBe("posted");
    expect(api.sent).toEqual([{ pageId: "111", pageToken: "page-token-111", text: before.body }]);
    expect((await posts(t.db))[0]).toMatchObject({ status: "posted", posted_via: "api", remote_id: "111_900001", post_url: "https://www.facebook.com/111_900001" });
    // A second press finds nothing to claim.
    expect(await publishPost(ctx, who(), ids[0])).toBe("not-found");
    expect(api.sent).toHaveLength(1);
  });

  it("sends nothing for a draft, without a Page, while a Page is still being chosen, or from another organisation", async () => {
    const { t, ids, api, ctx } = await ready();
    await t.db.withOrg(ORG, (tx) => setPostStatus(tx, FACEBOOK, ids[1], "draft", "ada@example.com"));
    expect(await publishPost(ctx, who(), ids[1])).toBe("not-found");
    expect(await publishPost(ctx, who(OTHER_ORG), ids[0])).toBe("not-connected");
    await beginConnection(t.db, KEY, { orgId: ORG, userId: USER, userToken: "u", pages: [page("111", "A"), page("222", "B")] });
    expect(await publishPost(ctx, who(), ids[0])).toBe("not-connected");
    await t.db.withOrg(ORG, (tx) => removeConnection(tx));
    expect(await publishPost(ctx, who(), ids[0])).toBe("not-connected");
    expect(api.sent).toEqual([]);
  });

  it("a refusal leaves the post approved with Facebook's reason", async () => {
    const { t, ids, ctx } = await ready({ fail: "rejected" });
    expect(await publishPost(ctx, who(), ids[0])).toBe("rejected");
    expect((await posts(t.db))[0]).toMatchObject({ status: "approved", posted_via: null, publish_error: "Duplicate posts cannot be published consecutively" });
  });

  it("a token Facebook no longer accepts asks for the Page to be connected again, and sends nothing until then", async () => {
    const { t, ids, api, ctx } = await ready({ fail: "token" });
    expect(await publishPost(ctx, who(), ids[0])).toBe("expired");
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx))).toMatchObject({ state: "connected", invalid: true });
    expect(await publishPost(ctx, who(), ids[0])).toBe("expired");
    expect(api.sent).toHaveLength(1);
    expect((await posts(t.db))[0].status).toBe("approved");
  });

  it("no answer from Facebook is left for a person to settle and is never sent again", async () => {
    const { t, ids, api, ctx } = await ready({ fail: "unknown" });
    expect(await publishPost(ctx, who(), ids[0])).toBe("unconfirmed");
    expect(await publishPost(ctx, who(), ids[0])).toBe("not-found");
    expect(api.sent).toHaveLength(1);
    await t.db.withOrg(ORG, async (tx) => expect(await setPostStatus(tx, FACEBOOK, ids[0], "posted", "ada@example.com")).toBe("ok"));
    expect((await posts(t.db))[0]).toMatchObject({ status: "posted", posted_via: "api" });
  });

  it("the daily limit is the Page's: a colleague's posts count too", async () => {
    const { ids, api, ctx } = await ready({ approve: 3 });
    const colleague = { orgId: ORG, userId: "00000000-0000-4000-8000-0000000000b2", email: "bob@example.com" };
    expect(await publishPost({ ...ctx, dailyPosts: 2 }, who(), ids[0])).toBe("posted");
    expect(await publishPost({ ...ctx, dailyPosts: 2 }, colleague, ids[1])).toBe("posted");
    expect(await publishPost({ ...ctx, dailyPosts: 2 }, who(), ids[2])).toBe("daily-cap");
    expect(api.sent).toHaveLength(2);
  });

  it("practice mode sends nothing, says so on the post, and its Page connects nothing outside practice mode", async () => {
    const { t, ids, ctx } = await ready();
    await savePracticeConnection(t.db, KEY, who());
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx))).toMatchObject({ state: "connected", pageName: PRACTICE_PAGE_NAME, practice: true });
    // Outside practice mode the pretend Page is no Page.
    expect(await publishPost(ctx, who(), ids[0])).toBe("not-connected");
    const practice = { ...ctx, api: createPracticeFacebookApi("success"), practice: true };
    expect(await publishPost(practice, who(), ids[0])).toBe("posted");
    expect((await posts(t.db))[0]).toMatchObject({ status: "posted", posted_via: "practice", remote_id: null, post_url: null });
    expect(await publishPost({ ...practice, api: createPracticeFacebookApi("refused") }, who(), ids[1])).toBe("rejected");
    expect(await publishPost({ ...practice, api: createPracticeFacebookApi("no-answer") }, who(), ids[1])).toBe("unconfirmed");
    expect((await posts(t.db))[1]).toMatchObject({ status: "unconfirmed", posted_via: "practice" });
  });

  it("speaks to Facebook as documented and tells a refusal from no answer", async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const calls: { url: string; method?: string; body: string }[] = [];
    const answering = (res: () => Response | Promise<Response>) =>
      createFacebookApi("v27.0", (async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method, body: String(init?.body ?? "") });
        return res();
      }) as typeof fetch);
    const args = { pageToken: "pt-1", pageId: "111", text: "Hello & welcome" };

    expect(await answering(() => json({ id: "111_222" })).publish(args)).toEqual({ id: "111_222" });
    expect(calls[0].url).toBe("https://graph.facebook.com/v27.0/111/feed");
    expect(calls[0].method).toBe("POST");
    // The token travels in the body, never in the address.
    expect(Object.fromEntries(new URLSearchParams(calls[0].body))).toEqual({ message: "Hello & welcome", access_token: "pt-1" });

    const refused = await answering(() => json({ error: { message: "Duplicate status message", code: 506 } }, 400)).publish(args).catch((e) => e);
    expect(refused).toBeInstanceOf(PostRejected);
    expect(refused).toMatchObject({ message: "Duplicate status message", signInNeeded: false });
    expect(await answering(() => json({ error: { message: "Error validating access token", code: 190 } }, 400)).publish(args).catch((e) => e)).toMatchObject({ signInNeeded: true });
    await expect(answering(() => json({}, 503)).publish(args)).rejects.toBeInstanceOf(PostUnknown);
    await expect(answering(() => { throw new Error("socket hang up"); }).publish(args)).rejects.toBeInstanceOf(PostUnknown);
    await expect(answering(() => json({ id: "weird" })).publish(args)).rejects.toBeInstanceOf(PostUnknown);
    // A Page id that is not digits never becomes part of an address.
    const n = calls.length;
    await expect(answering(() => json({ id: "1_2" })).publish({ ...args, pageId: "111/../me" })).rejects.toBeInstanceOf(PostRejected);
    expect(calls).toHaveLength(n);
    // Practice mode makes no request at all.
    expect((await createPracticeFacebookApi().publish(args)).id).toMatch(/^0_\d+$/);
  });
});
