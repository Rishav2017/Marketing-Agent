import type { Db, Tx } from "../db/client";
import { decrypt, encrypt } from "../google/crypto";
import { PostRejected, publishPost as publish, type PublishOutcome } from "../social/publish";
import { matchPost, reconcilePost, type ReconcileOutcome } from "../social/reconcile";
import { postUrl, type XApi } from "../tools/x";
import { X } from "./channel";
import { looseX, strictX } from "./match";
import { PRACTICE_X_NAME, PRACTICE_X_USER, XAuthError, type XGrant, type XTokens } from "./oauth";

export type XConnection = { name: string; username: string; connectedAt: Date; invalid: boolean; practice: boolean; limitedUntil: Date | null };

/** Store (or replace) a person's X connection. Both tokens are encrypted before they are written. */
export async function saveConnection(db: Db, encryptionKey: string, args: { orgId: string; userId: string } & XGrant) {
  await db.withOrg(args.orgId, (tx) =>
    tx.query(
      `insert into x_connections (org_id, user_id, x_user_id, username, name, access_token_enc, refresh_token_enc, scopes, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (org_id, user_id) do update set
         x_user_id = excluded.x_user_id, username = excluded.username, name = excluded.name, access_token_enc = excluded.access_token_enc,
         refresh_token_enc = excluded.refresh_token_enc, scopes = excluded.scopes, expires_at = excluded.expires_at, invalid = false, connected_at = now(),
         limited_until = null, refresh_started_at = null`,
      [
        args.orgId,
        args.userId,
        args.xUserId,
        args.username,
        args.name,
        encrypt(args.accessToken, encryptionKey),
        args.refreshToken ? encrypt(args.refreshToken, encryptionKey) : null,
        args.scopes.join(" "),
        args.expiresAt,
      ],
    ),
  );
}

/** Practice mode: a pretend account that never expires on its own. */
export const savePracticeConnection = (db: Db, encryptionKey: string, who: { orgId: string; userId: string }, now = new Date()) =>
  saveConnection(db, encryptionKey, {
    ...who,
    accessToken: "practice",
    refreshToken: null,
    expiresAt: new Date(now.getTime() + 365 * 86_400_000),
    scopes: [],
    xUserId: PRACTICE_X_USER,
    username: "practice",
    name: PRACTICE_X_NAME,
  });

/** The signed-in person's own connection. Never a token. */
export async function getConnection(tx: Tx, userId: string): Promise<XConnection | null> {
  const [row] = await tx.query<{ name: string; username: string; x_user_id: string; connected_at: Date; invalid: boolean; limited_until: Date | null }>(
    // A time that has passed holds nothing.
    `select name, username, x_user_id, connected_at, invalid, case when limited_until > now() then limited_until end as limited_until from x_connections where user_id = $1`,
    [userId],
  );
  if (!row) return null;
  return { name: row.name, username: row.username, connectedAt: new Date(row.connected_at), invalid: row.invalid, practice: row.x_user_id === PRACTICE_X_USER, limitedUntil: row.limited_until ? new Date(row.limited_until) : null };
}

/** Forget the tokens. Access can also be taken away on X, under the account's connected apps. */
export async function removeConnection(tx: Tx, userId: string) {
  await tx.query(`delete from x_connections where user_id = $1`, [userId]);
}

export type { PublishOutcome } from "../social/publish";

type PublishCtx = {
  db: Db;
  api: XApi;
  encryptionKey: string;
  dailyPosts: number;
  /** Asks X for a new access token. Given, so this file never talks to X itself. */
  refresh: (refreshToken: string, now: Date) => Promise<XTokens>;
  /** Practice mode: `api` sends nothing, and the post is recorded as a practice post without a link. */
  practice?: boolean;
  /** How long to wait between looks while another request renews the sign-in. For tests. */
  waitStepMs?: number;
};

/** Renew this long before the access token runs out, so it does not lapse on the way to X. */
const RENEW_EARLY_MS = 60_000;
/** A renewal that has not finished after this long was interrupted: another request may take over. */
const RENEW_CLAIM_SECONDS = 30;
/** How long a request waits for another's renewal before it gives up (nothing was sent). */
const RENEW_WAIT_MS = 15_000;

/**
 * A usable access token for a person's X connection. X's access token lasts two hours, and its
 * refresh token may be replaced each time it is used, so only ONE request renews at a time:
 *
 * 1. Under a row lock, held only for this short transaction: if the stored token is still good
 *    (perhaps another request just renewed it), use it. Otherwise mark the renewal as started.
 * 2. Ask X, holding no lock and no transaction.
 * 3. Store the new access token, the new refresh token and the expiry in one statement.
 *
 * A request that finds a renewal under way waits and reads again, then uses the token the other
 * stored. Only X saying the refresh token is no longer good ("invalid_grant") means "connect again";
 * a network error or a server error is a "try again" and leaves the connection as it was.
 * Every failure here is a PostRejected: nothing was sent.
 */
async function accessTokenFor(ctx: Pick<PublishCtx, "db" | "encryptionKey" | "refresh" | "waitStepMs">, who: { orgId: string; userId: string }, now: Date): Promise<string> {
  const deadline = Date.now() + RENEW_WAIT_MS;
  for (;;) {
    const step = await ctx.db.withOrg(who.orgId, async (tx) => {
      // Never queue behind a stuck lock for long.
      await tx.query(`set local lock_timeout = '5s'`);
      const [c] = await tx.query<{ x_user_id: string; access_token_enc: string; refresh_token_enc: string | null; expires_at: Date; renewing: boolean }>(
        `select x_user_id, access_token_enc, refresh_token_enc, expires_at,
                coalesce(refresh_started_at > now() - make_interval(secs => $2), false) as renewing
           from x_connections where user_id = $1 for update`,
        [who.userId, RENEW_CLAIM_SECONDS],
      );
      if (!c) return { kind: "gone" as const };
      if (c.x_user_id === PRACTICE_X_USER || new Date(c.expires_at).getTime() - RENEW_EARLY_MS > now.getTime()) return { kind: "token" as const, token: decrypt(c.access_token_enc, ctx.encryptionKey) };
      if (!c.refresh_token_enc) return { kind: "no-refresh" as const };
      if (c.renewing) return { kind: "wait" as const };
      await tx.query(`update x_connections set refresh_started_at = now() where user_id = $1`, [who.userId]);
      return { kind: "renew" as const, refreshToken: decrypt(c.refresh_token_enc, ctx.encryptionKey) };
    });

    if (step.kind === "token") return step.token;
    if (step.kind === "gone" || step.kind === "no-refresh") throw new PostRejected(401, "The X sign-in has run out. Connect X again.", true);
    if (step.kind === "wait") {
      if (Date.now() > deadline) throw new PostRejected(503, "The X sign-in is being renewed by another request. Nothing was posted; try again.", false, { kind: "unavailable" });
      await new Promise((r) => setTimeout(r, ctx.waitStepMs ?? 250));
      continue;
    }

    let fresh: XTokens;
    try {
      fresh = await ctx.refresh(step.refreshToken, now);
    } catch (err) {
      // The renewal is over, whatever happened: the next request may try.
      await ctx.db.withOrg(who.orgId, (tx) => tx.query(`update x_connections set refresh_started_at = null where user_id = $1`, [who.userId]));
      if (err instanceof XAuthError && err.code === "invalid_grant") throw new PostRejected(401, "X no longer accepts the sign-in. Connect X again.", true);
      throw new PostRejected(503, "X could not renew the sign-in just now. Nothing was posted; try again. If this keeps happening, connect X again.", false, { kind: "unavailable" });
    }
    await ctx.db.withOrg(who.orgId, (tx) =>
      tx.query(
        `update x_connections set access_token_enc = $2, refresh_token_enc = coalesce($3, refresh_token_enc), expires_at = $4, refresh_started_at = null where user_id = $1`,
        [
          who.userId,
          encrypt(fresh.accessToken, ctx.encryptionKey),
          // X may hand out a new refresh token with each renewal; keep the newest.
          fresh.refreshToken ? encrypt(fresh.refreshToken, ctx.encryptionKey) : null,
          fresh.expiresAt,
        ],
      ),
    );
    return fresh.accessToken;
  }
}

/**
 * Posts one approved post to the X account of the person who pressed the button (or scheduled it).
 * The once-only claim and the handling of an unclear answer are the shared core's (src/social/publish).
 * When X said posting must wait, nothing is claimed until that time.
 */
export function publishPost(ctx: PublishCtx, who: { orgId: string; userId: string; email: string }, postId: string, now = new Date()): Promise<PublishOutcome> {
  return publish({ db: ctx.db, channel: X, dailyPosts: ctx.dailyPosts, practice: ctx.practice }, who, postId, now, async (tx) => {
    const [conn] = await tx.query<{ x_user_id: string; username: string; invalid: boolean; limited_until: Date | null }>(
      `select x_user_id, username, invalid, limited_until from x_connections where user_id = $1`,
      [who.userId],
    );
    if (!conn) return "not-connected";
    const practice = conn.x_user_id === PRACTICE_X_USER;
    if (conn.invalid && (!practice || ctx.practice)) return "expired";

    return {
      practice,
      limitedUntil: conn.limited_until ? new Date(conn.limited_until) : null,
      async send(text) {
        const accessToken = await accessTokenFor(ctx, who, now);
        const { id, limitedUntil } = await ctx.api.publish({ accessToken, text, attempt: `${postId}-${now.getTime()}`, now });
        return { remoteId: id, url: postUrl(conn.username, id), limitedUntil };
      },
      async signInAgain(tx2) {
        await tx2.query(`update x_connections set invalid = true where user_id = $1`, [who.userId]);
      },
      async limited(tx2, until) {
        // The latest time stands: every limit that was used up must have room again.
        await tx2.query(`update x_connections set limited_until = greatest(coalesce(limited_until, $2::timestamptz), $2::timestamptz) where user_id = $1`, [who.userId, until]);
      },
    };
  });
}

/** When X says this person's posting may resume, or null when it is not held. */
export async function limitedUntil(tx: Tx, userId: string, now = new Date()): Promise<Date | null> {
  const [row] = await tx.query<{ limited_until: Date | null }>(`select limited_until from x_connections where user_id = $1`, [userId]);
  const until = row?.limited_until ? new Date(row.limited_until) : null;
  return until && until.getTime() > now.getTime() ? until : null;
}

/** X's clock and Markie's may differ a little: posts from this long before the attempt are looked at too. */
const CLOCK_SLACK_MS = 60_000;

/**
 * Looks on X for a post whose outcome is not known. It reads the posts of the account that sent
 * it, created since the attempt, and compares the text in the form X stores it. Read-only: it
 * never sends, and a post that is not found stays unconfirmed for a person.
 */
export function reconcileXPost(ctx: Pick<PublishCtx, "db" | "api" | "encryptionKey" | "refresh" | "waitStepMs">, orgId: string, postId: string, now = new Date()): Promise<ReconcileOutcome> {
  return reconcilePost({ db: ctx.db, channel: X }, orgId, postId, now, async (post) => {
    const [conn] = await ctx.db.withOrg(orgId, (tx) =>
      tx.query<{ x_user_id: string; username: string; invalid: boolean }>(`select x_user_id, username, invalid from x_connections where user_id = $1`, [post.postedByUser]),
    );
    // Without the account that sent it there is nobody to ask as.
    if (!conn || conn.invalid || conn.x_user_id === PRACTICE_X_USER) return "unavailable";
    try {
      const accessToken = await accessTokenFor(ctx, { orgId, userId: post.postedByUser }, now);
      const found = await ctx.api.recentPosts({ accessToken, userId: conn.x_user_id, since: new Date(post.startedAt.getTime() - CLOCK_SLACK_MS) });
      return { match: matchPost(post.body, found, strictX, looseX), urlOf: (id) => postUrl(conn.username, id) };
    } catch {
      // X could not be asked (limit, sign-in, no answer). Nothing is concluded from that.
      return "unavailable";
    }
  });
}
