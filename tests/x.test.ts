import { describe, expect, it } from "vitest";
import { XInput, xPosts } from "@/src/capabilities/x-posts";
import { validateCapability } from "@/src/capability";
import type { Db } from "@/src/db/client";
import { saveProfile } from "@/src/reddit/profile";
import { loadCalendar } from "@/src/schedule/calendar";
import { firePost, schedulePost } from "@/src/schedule/posts";
import { checkPost } from "@/src/social/checks";
import { draftSchema } from "@/src/social/draft";
import { beginBatch, draftNext, finishBatch, postLinkUrl, saveEdit, setPostStatus } from "@/src/social/run";
import { createPracticeXApi, createStubXApi, createXApi, XRejected, XUnknown } from "@/src/tools/x";
import { X } from "@/src/x/channel";
import { xLength } from "@/src/x/count";
import { authUrl, exchangeCode, pkce, refreshTokens, X_SCOPES, XAuthError, type XTokens } from "@/src/x/oauth";
import { getConnection, publishPost, removeConnection, saveConnection, savePracticeConnection } from "@/src/x/publish";
import { createHash } from "node:crypto";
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
const NOW = new Date("2027-01-04T09:00:00Z");
const who = (orgId = ORG) => ({ orgId, userId: USER, email: "ada@example.com" });
const CFG = { clientId: "client-id", clientSecret: "client-secret", redirectUri: "http://localhost:3000/connect/x/callback" };
type T = Awaited<ReturnType<typeof createTestDeps>>;
type Post = { id: string; body: string; tone: string; checks: string[]; status: string; post_url: string | null; remote_id: string | null; posted_via: string | null; publish_error: string | null };
const posts = (db: Db, orgId = ORG) => db.withOrg(orgId, (tx) => tx.query<Post>(`select * from x_posts order by created_at, position`));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function runBatch(t: T, wanted = 2) {
  const [{ id: batchId }] = await t.db.withOrg(ORG, (tx) => tx.query<{ id: string }>(`insert into x_batches (org_id, tone, wanted) values ($1, 'punchy', $2) returning id`, [ORG, wanted]));
  const { db, model, limits, prices } = t.deps;
  const ctx = { db, model, limits, prices, orgId: ORG, batchId, channel: X };
  const n = await beginBatch(ctx);
  for (let position = 1; position <= n; position++) await draftNext(ctx, position);
  await finishBatch(ctx, null);
}
const grant = (over: Partial<Parameters<typeof saveConnection>[2]> = {}) => ({
  orgId: ORG,
  userId: USER,
  accessToken: "access-1",
  refreshToken: "refresh-1",
  expiresAt: new Date(NOW.getTime() + 2 * 3600_000),
  scopes: X_SCOPES,
  xUserId: "2244994945",
  username: "acme",
  name: "Acme",
  ...over,
});
/** A seeded organisation with approved posts and a connected X account. */
async function ready(opts: { fail?: "rejected" | "unauthorized" | "unknown"; approve?: number; conn?: Partial<Parameters<typeof saveConnection>[2]> } = {}) {
  const t = await createTestDeps();
  await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, PROFILE));
  await runBatch(t, opts.approve ?? 2);
  const all = await posts(t.db);
  await t.db.withOrg(ORG, async (tx) => {
    for (const p of all) expect(await setPostStatus(tx, X, p.id, "approved", "ada@example.com")).toBe("ok");
  });
  await saveConnection(t.db, KEY, grant(opts.conn));
  const api = createStubXApi({ fail: opts.fail });
  const refreshed: string[] = [];
  const refresh = async (token: string): Promise<XTokens> => {
    refreshed.push(token);
    return { accessToken: "access-2", refreshToken: "refresh-2", expiresAt: new Date(NOW.getTime() + 2 * 3600_000), scopes: X_SCOPES };
  };
  return { t, ids: all.map((p) => p.id), api, refreshed, ctx: { db: t.db, api, encryptionKey: KEY, dailyPosts: 3, refresh } };
}

describe("counting the way X does", () => {
  it("a link is 23, an emoji 2, CJK 2, the rest 1", () => {
    expect(xLength("hello")).toBe(5);
    expect(xLength("see https://example.com/a/very/long/path/that/goes/on/and/on?with=things")).toBe(4 + 23);
    expect(xLength("see example.com now")).toBe(4 + 23 + 4);
    expect(xLength("ship it 🚀")).toBe(8 + 2);
    expect(xLength("👨‍👩‍👧‍👦")).toBe(2);
    expect(xLength("日本語")).toBe(6);
    expect(xLength("café")).toBe(4);
  });
  it("the limit applies to X's count, not to the number of characters", async () => {
    const t = await createTestDeps();
    await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, PROFILE));
    await runBatch(t, 1);
    const [post] = await posts(t.db);
    const longLink = `Read it: https://example.com/${"a".repeat(400)}`;
    expect(await t.db.withOrg(ORG, (tx) => saveEdit(tx, X, post.id, longLink))).toBe("ok");
    expect(await t.db.withOrg(ORG, (tx) => saveEdit(tx, X, post.id, "a".repeat(281)))).toBe("invalid");
    expect(await t.db.withOrg(ORG, (tx) => saveEdit(tx, X, post.id, "🚀".repeat(141)))).toBe("invalid");
    expect(draftSchema(X).safeParse({ angle: "An angle", body: "x".repeat(281) }).success).toBe(false);
    expect(draftSchema(X).safeParse({ angle: "An angle", body: "Short posts are fine on X." }).success).toBe(true);
  });
});

describe("the X capability", () => {
  it("conforms to the contract, has its own tones and nothing to post with", () => {
    expect(validateCapability(xPosts)).toEqual([]);
    expect(xPosts.requiredTools).toEqual(["model"]);
    expect(XInput.safeParse({ count: 2, tone: "punchy" }).success).toBe(true);
    expect(XInput.safeParse({ count: 2, tone: "thought_leader" }).success).toBe(false);
  });
  it("writes drafts into x_posts and flags a link and a mention", async () => {
    const t = await createTestDeps();
    await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, PROFILE));
    await runBatch(t, 2);
    const all = await posts(t.db);
    expect(all).toHaveLength(2);
    expect(all.every((p) => p.status === "draft" && xLength(p.body) <= 280)).toBe(true);
    expect(await posts(t.db, OTHER_ORG)).toEqual([]);
    const source = { product: { name: "Acme", description: "d", audience: "a" }, articles: [], voice: "" };
    const found = checkPost(X, "Thanks @someone, read more at acme.com today, it is worth the two minutes it takes.", source);
    expect(found.some((c) => c.includes("charges more"))).toBe(true);
    expect(found.some((c) => c.includes("Mentions another account"))).toBe(true);
    expect(postLinkUrl(X, "https://x.com/acme/status/123?s=20")).toBe("https://x.com/acme/status/123");
    expect(postLinkUrl(X, "https://twitter.com/acme/status/123")).toBe("https://twitter.com/acme/status/123");
    expect(postLinkUrl(X, "https://example.com/acme/status/123")).toBeNull();
  });
});

describe("connecting X", () => {
  it("sends the person to X with PKCE (S256) and only the scopes it needs", () => {
    const { verifier, challenge } = pkce();
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const url = new URL(authUrl(CFG, "state-1", challenge));
    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "client-id",
      redirect_uri: CFG.redirectUri,
      scope: "tweet.read tweet.write users.read offline.access",
      state: "state-1",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
  });

  it("swaps the code for tokens as a confidential client and reads who signed in", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/oauth2/token")) return json({ token_type: "bearer", expires_in: 7200, access_token: "at", refresh_token: "rt", scope: "tweet.write users.read tweet.read offline.access" });
      return json({ data: { id: "2244994945", name: "Acme Inc", username: "acme" } });
    }) as unknown as typeof globalThis.fetch;
    const got = await exchangeCode({ ...CFG, fetch }, "the-code", "the-verifier", NOW);
    expect(got).toMatchObject({ accessToken: "at", refreshToken: "rt", xUserId: "2244994945", username: "acme", name: "Acme Inc" });
    expect(got.expiresAt.toISOString()).toBe("2027-01-04T11:00:00.000Z");
    expect(calls[0].url).toBe("https://api.x.com/2/oauth2/token");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Basic ${Buffer.from("client-id:client-secret").toString("base64")}`);
    expect(Object.fromEntries(calls[0].init.body as URLSearchParams)).toEqual({ grant_type: "authorization_code", code: "the-code", redirect_uri: CFG.redirectUri, code_verifier: "the-verifier" });
    expect(calls[1].url).toBe("https://api.x.com/2/users/me?user.fields=id,name,username");
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe("Bearer at");
  });

  it("a failed exchange says why without the secret, and posting must have been allowed", async () => {
    const refuse = (async () => json({ error: "invalid_request", error_description: "Value passed for the authorization code was invalid." }, 400)) as unknown as typeof fetch;
    const err = await exchangeCode({ ...CFG, fetch: refuse }, "c", "v").catch((e) => e);
    expect(err).toBeInstanceOf(XAuthError);
    expect(String(err.message)).toContain("invalid_request");
    expect(String(err.message)).not.toContain("client-secret");
    const readOnly = (async () => json({ expires_in: 7200, access_token: "at", scope: "tweet.read users.read" })) as unknown as typeof fetch;
    await expect(exchangeCode({ ...CFG, fetch: readOnly }, "c", "v")).rejects.toMatchObject({ code: "missing_scopes" });
    const gone = (async () => json({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    await expect(refreshTokens({ ...CFG, fetch: gone }, "old")).rejects.toBeInstanceOf(XAuthError);
  });

  it("keeps the tokens encrypted and never hands them out", async () => {
    const t = await createTestDeps();
    await saveConnection(t.db, KEY, grant());
    const [row] = await t.db.withOrg(ORG, (tx) => tx.query<{ access_token_enc: string; refresh_token_enc: string }>(`select * from x_connections`));
    expect(row.access_token_enc).not.toContain("access-1");
    expect(row.refresh_token_enc).not.toContain("refresh-1");
    const conn = await t.db.withOrg(ORG, (tx) => getConnection(tx, USER));
    expect(conn).toMatchObject({ username: "acme", name: "Acme", invalid: false, practice: false });
    expect(JSON.stringify(conn)).not.toContain("access-1");
    expect(await t.db.withOrg(OTHER_ORG, (tx) => getConnection(tx, USER))).toBeNull();
    await t.db.withOrg(ORG, (tx) => removeConnection(tx, USER));
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx, USER))).toBeNull();
  });
});

describe("posting to X", () => {
  it("posts exactly the approved text, once, with the stored token", async () => {
    const { t, ids, api, refreshed, ctx } = await ready();
    const before = (await posts(t.db))[0];
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("posted");
    expect(api.sent).toEqual([{ accessToken: "access-1", text: before.body, attempt: `${ids[0]}-${NOW.getTime()}` }]);
    expect(refreshed).toEqual([]);
    expect((await posts(t.db))[0]).toMatchObject({ status: "posted", posted_via: "api", remote_id: "1900000000000000001", post_url: "https://x.com/acme/status/1900000000000000001" });
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("not-found");
    expect(api.sent).toHaveLength(1);
  });

  it("renews a run-out access token first, keeps the new tokens, and posts with the new one", async () => {
    const { t, ids, api, refreshed, ctx } = await ready({ conn: { expiresAt: new Date(NOW.getTime() - 1000) } });
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("posted");
    expect(refreshed).toEqual(["refresh-1"]);
    expect(api.sent[0].accessToken).toBe("access-2");
    // The next post uses what was stored, without renewing again.
    expect(await publishPost(ctx, who(), ids[1], NOW)).toBe("posted");
    expect(refreshed).toEqual(["refresh-1"]);
    expect(api.sent[1].accessToken).toBe("access-2");
    expect((await t.db.withOrg(ORG, (tx) => getConnection(tx, USER)))?.invalid).toBe(false);
  });

  it("when the sign-in cannot be renewed nothing is sent: connect again, or try again", async () => {
    const a = await ready({ conn: { expiresAt: new Date(NOW.getTime() - 1000) } });
    const gone = { ...a.ctx, refresh: async () => Promise.reject(new XAuthError("invalid_grant")) };
    expect(await publishPost(gone, who(), a.ids[0], NOW)).toBe("expired");
    expect(a.api.sent).toEqual([]);
    expect((await posts(a.t.db))[0].status).toBe("approved");
    expect((await a.t.db.withOrg(ORG, (tx) => getConnection(tx, USER)))?.invalid).toBe(true);
    expect(await publishPost(a.ctx, who(), a.ids[0], NOW)).toBe("expired");

    const b = await ready({ conn: { expiresAt: new Date(NOW.getTime() - 1000) } });
    const down = { ...b.ctx, refresh: async () => Promise.reject(new Error("socket hang up")) };
    expect(await publishPost(down, who(), b.ids[0], NOW)).toBe("rejected");
    expect((await posts(b.t.db))[0]).toMatchObject({ status: "approved" });
    expect((await b.t.db.withOrg(ORG, (tx) => getConnection(tx, USER)))?.invalid).toBe(false);

    const c = await ready({ conn: { expiresAt: new Date(NOW.getTime() - 1000), refreshToken: null } });
    expect(await publishPost(c.ctx, who(), c.ids[0], NOW)).toBe("expired");
    expect(c.api.sent).toEqual([]);
  }, 60_000);

  it("sends nothing for a draft, without a connection, or from another organisation", async () => {
    const { t, ids, api, ctx } = await ready();
    await t.db.withOrg(ORG, (tx) => setPostStatus(tx, X, ids[1], "draft", "ada@example.com"));
    expect(await publishPost(ctx, who(), ids[1], NOW)).toBe("not-found");
    expect(await publishPost(ctx, who(OTHER_ORG), ids[0], NOW)).toBe("not-connected");
    await t.db.withOrg(ORG, (tx) => removeConnection(tx, USER));
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("not-connected");
    expect(api.sent).toEqual([]);
  });

  it("a refusal leaves the post approved with X's reason; a 401 asks to connect again; no answer is never retried", async () => {
    const r = await ready({ fail: "rejected" });
    expect(await publishPost(r.ctx, who(), r.ids[0], NOW)).toBe("rejected");
    expect((await posts(r.t.db))[0]).toMatchObject({ status: "approved", posted_via: null, publish_error: "You are not allowed to create a Tweet with duplicate content." });

    const u = await ready({ fail: "unauthorized" });
    expect(await publishPost(u.ctx, who(), u.ids[0], NOW)).toBe("expired");
    expect((await u.t.db.withOrg(ORG, (tx) => getConnection(tx, USER)))?.invalid).toBe(true);

    const n = await ready({ fail: "unknown" });
    expect(await publishPost(n.ctx, who(), n.ids[0], NOW)).toBe("unconfirmed");
    expect(await publishPost(n.ctx, who(), n.ids[0], NOW)).toBe("not-found");
    expect(n.api.sent).toHaveLength(1);
  }, 60_000);

  it("the daily limit is each person's own", async () => {
    const { ids, api, ctx } = await ready({ approve: 3 });
    expect(await publishPost({ ...ctx, dailyPosts: 2 }, who(), ids[0], NOW)).toBe("posted");
    expect(await publishPost({ ...ctx, dailyPosts: 2 }, who(), ids[1], NOW)).toBe("posted");
    expect(await publishPost({ ...ctx, dailyPosts: 2 }, who(), ids[2], NOW)).toBe("daily-cap");
    expect(api.sent).toHaveLength(2);
  });

  it("practice mode sends nothing, says so on the post, and connects nothing outside practice mode", async () => {
    const { t, ids, ctx } = await ready();
    await savePracticeConnection(t.db, KEY, { orgId: ORG, userId: USER }, NOW);
    expect(await t.db.withOrg(ORG, (tx) => getConnection(tx, USER))).toMatchObject({ practice: true });
    // Outside practice mode a practice connection is no connection.
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("not-connected");
    const practice = { ...ctx, api: createPracticeXApi("success"), practice: true };
    expect(await publishPost(practice, who(), ids[0], NOW)).toBe("posted");
    expect((await posts(t.db))[0]).toMatchObject({ status: "posted", posted_via: "practice", remote_id: null, post_url: null });
    await expect(createPracticeXApi("refused").publish({ accessToken: "t", text: "x", attempt: "a" })).rejects.toBeInstanceOf(XRejected);
    await expect(createPracticeXApi("no-answer").publish({ accessToken: "t", text: "x", attempt: "a" })).rejects.toBeInstanceOf(XUnknown);
  });

  it("speaks to X as documented and tells a refusal from no answer", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = createXApi((async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return json({ data: { id: "1445880548472328192", text: "Hello" } }, 201);
    }) as unknown as typeof fetch);
    expect(await ok.publish({ accessToken: "at", text: "Hello", attempt: "post-1-123" })).toEqual({ id: "1445880548472328192", limitedUntil: null });
    expect(calls[0].url).toBe("https://api.x.com/2/tweets");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ text: "Hello" });
    expect(calls[0].init.headers).toMatchObject({ authorization: "Bearer at", "content-type": "application/json", "idempotency-key": "post-1-123" });

    const answer = (status: number, body: unknown) => createXApi((async () => json(body, status)) as unknown as typeof fetch).publish({ accessToken: "at", text: "Hello", attempt: "a" });
    await expect(answer(403, { title: "Forbidden", detail: "You are not allowed to create a Tweet with duplicate content." })).rejects.toMatchObject({ status: 403, signInNeeded: false, message: "You are not allowed to create a Tweet with duplicate content." });
    await expect(answer(401, { title: "Unauthorized" })).rejects.toMatchObject({ status: 401, signInNeeded: true });
    await expect(answer(429, {})).rejects.toBeInstanceOf(XRejected);
    await expect(answer(503, {})).rejects.toBeInstanceOf(XUnknown);
    await expect(answer(201, { data: {} })).rejects.toBeInstanceOf(XUnknown);
    const dead = createXApi((async () => Promise.reject(new Error("ECONNRESET"))) as unknown as typeof fetch);
    await expect(dead.publish({ accessToken: "at", text: "Hello", attempt: "a" })).rejects.toBeInstanceOf(XUnknown);
  });
});

describe("X posts on the schedule and the calendar", () => {
  it("an approved X post can be scheduled, fires once, and shows on the calendar", async () => {
    const { t, ids, api, ctx } = await ready();
    const at = new Date("2027-01-07T10:00:00Z");
    const made = await t.db.withOrg(ORG, (tx) => schedulePost(tx, who(), "x", ids[0], at, NOW));
    if (typeof made === "string") throw new Error(made);
    const range = [new Date("2027-01-01T00:00:00Z"), new Date("2027-02-01T00:00:00Z")] as const;
    expect((await t.db.withOrg(ORG, (tx) => loadCalendar(tx, ...range))).map((i) => [i.kind, i.href])).toEqual([["scheduled", "/x?show=approved"]]);
    const publish = (_c: string, w: { orgId: string; userId: string; email: string }, postId: string) => publishPost(ctx, w, postId, at);
    expect(await firePost(t.db, ORG, made.id, at, publish)).toBe("done");
    expect(await firePost(t.db, ORG, made.id, at, publish)).toBe("nothing");
    expect(api.sent).toHaveLength(1);
  });
});
