import { describe, expect, it } from "vitest";
import type { Db } from "@/src/db/client";
import { firePost, schedulePost } from "@/src/schedule/posts";
import { matchPost } from "@/src/social/reconcile";
import { setPostStatus } from "@/src/social/run";
import { classify, createPracticeXApi, createStubXApi, createXApi, resumeAt, XRejected } from "@/src/tools/x";
import { X } from "@/src/x/channel";
import { looseX, strictX } from "@/src/x/match";
import { X_SCOPES, XAuthError, type XTokens } from "@/src/x/oauth";
import { getConnection, limitedUntil, publishPost, reconcileXPost, saveConnection, savePracticeConnection } from "@/src/x/publish";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const USER = "00000000-0000-4000-8000-0000000000a1";
const KEY = Buffer.alloc(32, 7).toString("base64");
const NOW = new Date("2027-01-04T09:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const epoch = (d: Date) => String(Math.floor(d.getTime() / 1000));
const who = (orgId = ORG) => ({ orgId, userId: USER, email: "ada@example.com" });
type Row = { id: string; status: string; post_url: string | null; remote_id: string | null; posted_via: string | null; publish_error: string | null; publish_error_kind: string | null; decided_by: string | null; reconcile: { result: string; checks: number; url?: string } | null };
const post = async (db: Db, id: string) => (await db.withOrg(ORG, (tx) => tx.query<Row>(`select * from x_posts where id = $1`, [id])))[0];
const TEXT = ["Ship the boring fix first. Read more: https://acme.com/blog/fixes & tell us <what> you think", "A second post about briefs.", "A third post."];

/** Approved posts and a connected X account, with a client that answers as told. */
async function ready(opts: Parameters<typeof createStubXApi>[0] & { expired?: boolean; refreshToken?: string | null } = {}) {
  const { db } = await createTestDb();
  const ids = await db.withOrg(ORG, async (tx) => {
    const [b] = await tx.query<{ id: string }>(`insert into x_batches (org_id, tone, wanted) values ($1, 'punchy', 3) returning id`, [ORG]);
    const out: string[] = [];
    for (const [i, body] of TEXT.entries()) {
      const [p] = await tx.query<{ id: string }>(
        `insert into x_posts (org_id, batch_id, position, tone, angle, body, original_body, status) values ($1, $2, $3, 'punchy', 'An angle', $4, $4, 'approved') returning id`,
        [ORG, b.id, i + 1, body],
      );
      out.push(p.id);
    }
    return out;
  });
  await saveConnection(db, KEY, {
    orgId: ORG,
    userId: USER,
    accessToken: "access-1",
    refreshToken: opts.refreshToken === undefined ? "refresh-1" : opts.refreshToken,
    expiresAt: opts.expired ? at(-1) : at(120),
    scopes: X_SCOPES,
    xUserId: "2244994945",
    username: "acme",
    name: "Acme",
  });
  const api = createStubXApi(opts);
  const refreshed: string[] = [];
  const refresh = async (token: string): Promise<XTokens> => {
    refreshed.push(token);
    return { accessToken: "access-2", refreshToken: "refresh-2", expiresAt: at(120), scopes: X_SCOPES };
  };
  return { db, ids, api, refreshed, ctx: { db, api, encryptionKey: KEY, dailyPosts: 5, refresh, waitStepMs: 5 } };
}
const conn = (db: Db) => db.withOrg(ORG, (tx) => tx.query<{ limited_until: Date | null; refresh_started_at: Date | null; invalid: boolean }>(`select limited_until, refresh_started_at, invalid from x_connections`)).then((r) => r[0]);
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("why X refused", () => {
  it("is read from the status, the problem type and the numbered codes", () => {
    expect(classify(429, {})).toBe("rate_limited");
    expect(classify(403, { type: "https://api.twitter.com/2/problems/usage-capped" })).toBe("rate_limited");
    expect(classify(403, { errors: [{ code: 185 }] })).toBe("rate_limited");
    expect(classify(401, {})).toBe("sign_in");
    expect(classify(403, { errors: [{ code: 187, message: "Status is a duplicate." }] })).toBe("duplicate");
    expect(classify(403, { type: "https://api.x.com/2/problems/client-forbidden" })).toBe("not_permitted");
    expect(classify(403, { errors: [{ code: 326 }] })).toBe("not_permitted");
    expect(classify(400, { type: "https://api.x.com/2/problems/invalid-request" })).toBe("invalid");
    expect(classify(403, { errors: [{ code: 186 }] })).toBe("invalid");
  });

  it("never from the words of a message", () => {
    expect(classify(403, { detail: "You are not allowed to create a Tweet with duplicate content.", title: "Forbidden" })).toBe("other");
    expect(classify(403, { detail: "Rate limit exceeded, too many requests, unauthorized" })).toBe("other");
  });
});

describe("when posting may resume", () => {
  const h = (o: Record<string, string>) => new Headers(o);

  it("is the latest reset among the limits that are used up", () => {
    // The 15-minute window has room again at +10; the day's limit for the person only at +300. The day's limit binds.
    const headers = h({ "x-rate-limit-remaining": "0", "x-rate-limit-reset": epoch(at(10)), "x-user-limit-24hour-remaining": "0", "x-user-limit-24hour-reset": epoch(at(300)), "x-app-limit-24hour-remaining": "912", "x-app-limit-24hour-reset": epoch(at(900)) });
    expect(resumeAt(headers, NOW, true)).toEqual(at(300));
    // A limit with room left does not hold anything.
    expect(resumeAt(h({ "x-rate-limit-remaining": "0", "x-rate-limit-reset": epoch(at(10)), "x-user-limit-24hour-remaining": "3", "x-user-limit-24hour-reset": epoch(at(300)) }), NOW, true)).toEqual(at(10));
  });

  it("counts retry-after on a refusal, waits one window with nothing to go by, and believes no time past a day", () => {
    expect(resumeAt(h({ "retry-after": "120" }), NOW, true)).toEqual(at(2));
    expect(resumeAt(h({ "retry-after": "120", "x-rate-limit-remaining": "0", "x-rate-limit-reset": epoch(at(9)) }), NOW, true)).toEqual(at(9));
    expect(resumeAt(h({}), NOW, true)).toEqual(at(15));
    expect(resumeAt(h({ "x-rate-limit-remaining": "0", "x-rate-limit-reset": epoch(at(-5)) }), NOW, true)).toEqual(at(15));
    expect(resumeAt(h({ "x-user-limit-24hour-remaining": "0", "x-user-limit-24hour-reset": epoch(at(60 * 24 * 40)) }), NOW, true)).toEqual(at(60 * 25));
  });

  it("after a post that went out, holds the next one only when a limit is now used up", () => {
    expect(resumeAt(h({ "x-rate-limit-remaining": "41", "x-rate-limit-reset": epoch(at(10)) }), NOW, false)).toBeNull();
    expect(resumeAt(h({ "retry-after": "120" }), NOW, false)).toBeNull();
    expect(resumeAt(h({ "x-user-limit-24hour-remaining": "0", "x-user-limit-24hour-reset": epoch(at(300)) }), NOW, false)).toEqual(at(300));
  });

  it("the client reads it from X's answers", async () => {
    const limited = createXApi((async () => json({ title: "Too Many Requests", detail: "Too Many Requests", type: "about:blank", status: 429 }, 429, { "x-user-limit-24hour-remaining": "0", "x-user-limit-24hour-reset": epoch(at(300)) })) as unknown as typeof fetch);
    const err = await limited.publish({ accessToken: "at", text: "Hello", attempt: "a", now: NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(XRejected);
    expect(err).toMatchObject({ kind: "rate_limited", retryAt: at(300), signInNeeded: false });

    const last = createXApi((async () => json({ data: { id: "1445880548472328192" } }, 201, { "x-rate-limit-remaining": "0", "x-rate-limit-reset": epoch(at(7)) })) as unknown as typeof fetch);
    expect(await last.publish({ accessToken: "at", text: "Hello", attempt: "a", now: NOW })).toEqual({ id: "1445880548472328192", limitedUntil: at(7) });
  });
});

describe("X's limit on posting", () => {
  it("is remembered on the connection, and nothing is claimed or sent before the time X gave", async () => {
    const { db, ids, api, ctx } = await ready({ fail: "limited", retryAt: at(300) });
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("rate-limited");
    expect(await post(db, ids[0])).toMatchObject({ status: "approved", posted_via: null, publish_error_kind: "rate_limited", publish_error: "Too Many Requests" });
    expect((await conn(db)).limited_until).toEqual(at(300));
    expect(await db.withOrg(ORG, (tx) => limitedUntil(tx, USER, at(10)))).toEqual(at(300));

    // Ten minutes later: still held. X is not asked, and the post is not claimed.
    expect(await publishPost(ctx, who(), ids[1], at(10))).toBe("rate-limited");
    expect(api.sent).toHaveLength(1);
    expect((await post(db, ids[1])).status).toBe("approved");

    // After the time the post goes out.
    api.opts.fail = undefined;
    expect(await publishPost(ctx, who(), ids[1], at(301))).toBe("posted");
    expect(await db.withOrg(ORG, (tx) => limitedUntil(tx, USER, at(301)))).toBeNull();
  });

  it("the latest time stands, and a post that used up a limit holds the next one", async () => {
    const { db, ids, api, ctx } = await ready({ limitedUntil: at(300) });
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("posted");
    expect((await conn(db)).limited_until).toEqual(at(300));
    expect(await publishPost(ctx, who(), ids[1], at(5))).toBe("rate-limited");
    expect(api.sent).toHaveLength(1);

    // A shorter limit reported later does not bring the time forward.
    api.opts.limitedUntil = at(310);
    expect(await publishPost(ctx, who(), ids[1], at(301))).toBe("posted");
    expect((await conn(db)).limited_until).toEqual(at(310));
  });

  it("the connection card is told of a hold only while it lasts (by the real clock)", async () => {
    const { db } = await ready();
    const shown = async (until: string) => {
      await db.withOrg(ORG, (tx) => tx.query(`update x_connections set limited_until = $1`, [until]));
      return (await db.withOrg(ORG, (tx) => getConnection(tx, USER)))!.limitedUntil;
    };
    expect(await shown("2099-01-01T00:00:00Z")).toEqual(new Date("2099-01-01T00:00:00Z"));
    expect(await shown("2020-01-01T00:00:00Z")).toBeNull();
  });

  it("connecting again clears the hold", async () => {
    const { db, ids, ctx } = await ready({ fail: "limited", retryAt: at(300) });
    await publishPost(ctx, who(), ids[0], NOW);
    await saveConnection(db, KEY, { orgId: ORG, userId: USER, accessToken: "a", refreshToken: "r", expiresAt: at(120), scopes: X_SCOPES, xUserId: "2244994945", username: "acme", name: "Acme" });
    expect((await conn(db)).limited_until).toBeNull();
  });
});

describe("renewing the X sign-in", () => {
  it("is done by one request at a time: the second waits and uses the token the first stored", async () => {
    const { db, ids, api, ctx } = await ready({ expired: true });
    const used: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const refresh = async (token: string): Promise<XTokens> => {
      used.push(token);
      await gate;
      return { accessToken: "access-2", refreshToken: "refresh-2", expiresAt: at(120), scopes: X_SCOPES };
    };
    const both = Promise.all([publishPost({ ...ctx, refresh }, who(), ids[0], NOW), publishPost({ ...ctx, refresh }, who(), ids[1], NOW)]);
    // Both posts are claimed and want a token; only one asks X.
    await expect.poll(async () => (await conn(db)).refresh_started_at !== null).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    expect(used).toEqual(["refresh-1"]);
    release();
    expect(await both).toEqual(["posted", "posted"]);
    // The refresh token was used once, and both posts went out with the new access token.
    expect(used).toEqual(["refresh-1"]);
    expect(api.sent.map((s) => s.accessToken)).toEqual(["access-2", "access-2"]);
    expect(await conn(db)).toMatchObject({ refresh_started_at: null, invalid: false });
  }, 60_000);

  it("a network error or a server error is a try-again, never a disconnect", async () => {
    for (const failure of [new Error("socket hang up"), new XAuthError("http_503"), new XAuthError("invalid_request", "Value passed for the token was invalid.")]) {
      const { db, ids, api, refreshed, ctx } = await ready({ expired: true });
      expect(await publishPost({ ...ctx, refresh: async () => Promise.reject(failure) }, who(), ids[0], NOW)).toBe("rejected");
      expect(api.sent).toEqual([]);
      expect(await post(db, ids[0])).toMatchObject({ status: "approved", publish_error_kind: "unavailable" });
      // The connection is as it was, and the renewal is free to be tried again: the next press posts.
      expect(await conn(db)).toMatchObject({ invalid: false, refresh_started_at: null });
      expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("posted");
      expect(refreshed).toEqual(["refresh-1"]);
    }
  }, 120_000);

  it("only X saying the refresh token is no longer good means connect again", async () => {
    const { db, ids, api, ctx } = await ready({ expired: true });
    expect(await publishPost({ ...ctx, refresh: async () => Promise.reject(new XAuthError("invalid_grant")) }, who(), ids[0], NOW)).toBe("expired");
    expect(api.sent).toEqual([]);
    expect(await conn(db)).toMatchObject({ invalid: true, refresh_started_at: null });
    expect(await post(db, ids[0])).toMatchObject({ status: "approved", publish_error_kind: "sign_in" });
  });

  it("a renewal that was interrupted is taken over", async () => {
    const { db, ids, refreshed, ctx } = await ready({ expired: true });
    await db.withOrg(ORG, (tx) => tx.query(`update x_connections set refresh_started_at = now() - interval '5 minutes'`));
    expect(await publishPost(ctx, who(), ids[0], NOW)).toBe("posted");
    expect(refreshed).toEqual(["refresh-1"]);
  });
});

describe("comparing a sent text with what X stored", () => {
  const SENT = TEXT[0];
  // X's form of the same post: the link is a t.co address and & < > are entities.
  const STORED = "Ship the boring fix first. Read more: https://t.co/AbC123xyz0 &amp; tell us &lt;what&gt; you think";
  const match = (found: { id: string; text: string }[], sent = SENT) => matchPost(sent, found, strictX, looseX);

  it("is certain for the one post that is the same once X's own changes are undone", () => {
    expect(strictX(SENT)).toBe(strictX(STORED));
    expect(match([{ id: "9", text: "Something else entirely." }, { id: "7", text: STORED }])).toEqual({ kind: "exact", id: "7" });
    expect(match([{ id: "7", text: `  ${STORED}\n` }])).toEqual({ kind: "exact", id: "7" });
  });

  it("is only a likeness when two posts match, when punctuation or case differ, or when the copy is cut off", () => {
    expect(match([{ id: "7", text: STORED }, { id: "8", text: STORED }])).toEqual({ kind: "fuzzy", id: "7" });
    expect(match([{ id: "7", text: STORED.replace("first.", "first").replace("Ship the", "SHIP THE") }])).toEqual({ kind: "fuzzy", id: "7" });
    expect(match([{ id: "7", text: STORED.slice(0, 88) }])).toEqual({ kind: "fuzzy", id: "7" });
  });

  it("is nothing for a different text, a short fragment, or an empty list", () => {
    expect(match([{ id: "7", text: "Ship the boring fix first." }])).toEqual({ kind: "none" });
    expect(match([{ id: "7", text: "A post about something else, with https://t.co/AbC123xyz0" }])).toEqual({ kind: "none" });
    expect(match([])).toEqual({ kind: "none" });
    expect(match([{ id: "7", text: "https://t.co/AbC123xyz0" }], "https://acme.com")).toEqual({ kind: "exact", id: "7" });
    expect(match([{ id: "7", text: "!!!" }], "...")).toEqual({ kind: "none" });
  });
});

describe("looking on X for a post whose outcome is not known", () => {
  const STORED = "Ship the boring fix first. Read more: https://t.co/AbC123xyz0 &amp; tell us &lt;what&gt; you think";
  async function unconfirmed(timeline: Parameters<typeof createStubXApi>[0] extends infer O ? (O extends { timeline?: infer T } ? T : never) : never) {
    const r = await ready({ fail: "unknown", timeline });
    expect(await publishPost(r.ctx, who(), r.ids[0], NOW)).toBe("unconfirmed");
    return r;
  }

  it("marks it posted when the account's own posts since the attempt hold exactly that text", async () => {
    const { db, ids, api, ctx } = await unconfirmed([{ id: "1900000000000000777", text: STORED }]);
    expect(await reconcileXPost(ctx, ORG, ids[0], at(1))).toBe("posted");
    expect(await post(db, ids[0])).toMatchObject({
      status: "posted",
      posted_via: "api",
      remote_id: "1900000000000000777",
      post_url: "https://x.com/acme/status/1900000000000000777",
      decided_by: "Markie (found on X)",
      publish_error: null,
      reconcile: null,
    });
    // It asked as the account that sent it, for posts from the attempt on (a minute of slack), and sent nothing.
    expect(api.looked).toEqual([{ accessToken: "access-1", userId: "2244994945", since: at(-1) }]);
    expect(api.sent).toHaveLength(1);
    expect(await reconcileXPost(ctx, ORG, ids[0], at(5))).toBe("settled");
    expect(api.looked).toHaveLength(1);
  });

  it("leaves it unconfirmed with a note when it is not there, however often it looks", async () => {
    const { db, ids, api, ctx } = await unconfirmed([{ id: "1", text: "An older post about something else." }]);
    expect(await reconcileXPost(ctx, ORG, ids[0], at(1))).toBe("none");
    expect(await reconcileXPost(ctx, ORG, ids[0], at(5))).toBe("none");
    expect(await post(db, ids[0])).toMatchObject({ status: "unconfirmed", remote_id: null, reconcile: { result: "none", checks: 2, checkedAt: at(5).toISOString() } });
    // Never sendable again from here, and never sent.
    expect(await publishPost(ctx, who(), ids[0], at(6))).toBe("not-found");
    expect(api.sent).toHaveLength(1);
  });

  it("shows a likeness to a person and decides nothing", async () => {
    const { db, ids, ctx } = await unconfirmed([{ id: "1900000000000000778", text: STORED.replace("first.", "first") }]);
    expect(await reconcileXPost(ctx, ORG, ids[0], at(1))).toBe("suggested");
    expect(await post(db, ids[0])).toMatchObject({ status: "unconfirmed", remote_id: null, post_url: null, reconcile: { result: "suggested", url: "https://x.com/acme/status/1900000000000000778", checks: 1 } });
    // The person settles it, and the note goes.
    expect(await db.withOrg(ORG, (tx) => setPostStatus(tx, X, ids[0], "posted", "ada@example.com", "https://x.com/acme/status/1900000000000000778"))).toBe("ok");
    expect(await post(db, ids[0])).toMatchObject({ status: "posted", posted_via: "api", reconcile: null });
  });

  it("concludes nothing when X cannot be asked", async () => {
    const down = await unconfirmed("down");
    expect(await reconcileXPost(down.ctx, ORG, down.ids[0], at(1))).toBe("unavailable");
    expect(await post(down.db, down.ids[0])).toMatchObject({ status: "unconfirmed", reconcile: null });

    const gone = await unconfirmed([{ id: "1900000000000000777", text: STORED }]);
    await gone.db.withOrg(ORG, (tx) => tx.query(`update x_connections set invalid = true`));
    expect(await reconcileXPost(gone.ctx, ORG, gone.ids[0], at(1))).toBe("unavailable");
    expect(gone.api.looked).toEqual([]);
  });

  it("touches only an unconfirmed post of its own organisation, and never a practice post", async () => {
    const { db, ids, api, ctx } = await unconfirmed([{ id: "1900000000000000777", text: STORED }]);
    // An approved post is not looked for.
    expect(await reconcileXPost(ctx, ORG, ids[1], at(1))).toBe("settled");
    // Another organisation cannot reach the post.
    expect(await reconcileXPost(ctx, OTHER_ORG, ids[0], at(1))).toBe("settled");
    expect(api.looked).toEqual([]);
    expect((await post(db, ids[0])).status).toBe("unconfirmed");

    await savePracticeConnection(db, KEY, { orgId: ORG, userId: USER }, NOW);
    expect(await publishPost({ ...ctx, api: createPracticeXApi("no-answer"), practice: true }, who(), ids[2], NOW)).toBe("unconfirmed");
    expect(await reconcileXPost(ctx, ORG, ids[2], at(1))).toBe("skipped");
    expect(api.looked).toEqual([]);
  });

  it("asks X as documented: the account's posts since a time, with the stored token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = createXApi((async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return json({ data: [{ id: "1900000000000000777", text: STORED, edit_history_tweet_ids: ["1900000000000000777"] }, { id: "not-an-id", text: "x" }], meta: { result_count: 2 } });
    }) as unknown as typeof fetch);
    expect(await api.recentPosts({ accessToken: "at", userId: "2244994945", since: at(-1) })).toEqual([{ id: "1900000000000000777", text: STORED }]);
    expect(calls[0].url).toBe("https://api.x.com/2/users/2244994945/tweets?max_results=10&start_time=2027-01-04T08%3A59%3A00Z");
    expect(calls[0].init.method).toBeUndefined();
    expect(calls[0].init.headers).toMatchObject({ authorization: "Bearer at" });

    const empty = createXApi((async () => json({ meta: { result_count: 0 } })) as unknown as typeof fetch);
    expect(await empty.recentPosts({ accessToken: "at", userId: "2244994945", since: NOW })).toEqual([]);
    const limited = createXApi((async () => json({ title: "Too Many Requests" }, 429)) as unknown as typeof fetch);
    await expect(limited.recentPosts({ accessToken: "at", userId: "2244994945", since: NOW })).rejects.toMatchObject({ kind: "rate_limited" });
    await expect(api.recentPosts({ accessToken: "at", userId: "../../2/tweets", since: NOW })).rejects.toMatchObject({ kind: "invalid" });
    expect(calls).toHaveLength(1);
  });
});

describe("a scheduled post that meets X's limit", () => {
  const RUN = at(60);
  async function scheduled() {
    const r = await ready();
    const made = await r.db.withOrg(ORG, (tx) => schedulePost(tx, who(), "x", r.ids[0], RUN, NOW));
    if (typeof made === "string") throw new Error(made);
    const row = async () => (await r.db.withOrg(ORG, (tx) => tx.query<{ status: string; reason: string | null; attempts: number; run_at: Date }>(`select status, reason, attempts, run_at from scheduled_posts where id = $1`, [made.id])))[0];
    return { ...r, id: made.id, row };
  }
  const limited = async () => "rate-limited" as const;

  it("waits once more, until a minute after the time X gave, and then goes out", async () => {
    const t = await scheduled();
    const first = await firePost(t.db, ORG, t.id, RUN, limited, async () => at(90));
    expect(first).toEqual({ retryAt: at(91) });
    expect(await t.row()).toMatchObject({ status: "scheduled", attempts: 1, run_at: at(91) });
    // Too early: nothing is claimed.
    expect(await firePost(t.db, ORG, t.id, at(70), limited, async () => at(90))).toBe("nothing");
    expect(await firePost(t.db, ORG, t.id, at(91), async () => "posted", async () => null)).toBe("done");
    expect((await t.row()).status).toBe("done");
  });

  it("is not tried a third time: a second limit is told to a person", async () => {
    const t = await scheduled();
    await firePost(t.db, ORG, t.id, RUN, limited, async () => at(90));
    expect(await firePost(t.db, ORG, t.id, at(91), limited, async () => at(200))).toBe("missed");
    const row = await t.row();
    expect(row).toMatchObject({ status: "missed", attempts: 1 });
    expect(row.reason).toMatch(/still reached when Markie tried once more/);
    expect(await firePost(t.db, ORG, t.id, at(201), async () => "posted", async () => null)).toBe("nothing");
    expect((await post(t.db, t.ids[0])).status).toBe("approved");
  });

  it("is not retried when the network gave no time, or one too far off", async () => {
    const a = await scheduled();
    expect(await firePost(a.db, ORG, a.id, RUN, limited, async () => null)).toBe("missed");
    const b = await scheduled();
    expect(await firePost(b.db, ORG, b.id, RUN, limited, async () => at(60 + 7 * 60))).toBe("missed");
    const c = await scheduled();
    expect(await firePost(c.db, ORG, c.id, RUN, limited)).toBe("missed");
  }, 60_000);
});
