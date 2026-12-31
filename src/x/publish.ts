import type { Db, Tx } from "../db/client";
import { decrypt, encrypt } from "../google/crypto";
import { PostRejected, publishPost as publish, type PublishOutcome } from "../social/publish";
import { postUrl, type XApi } from "../tools/x";
import { X } from "./channel";
import { PRACTICE_X_NAME, PRACTICE_X_USER, XAuthError, type XGrant, type XTokens } from "./oauth";

export type XConnection = { name: string; username: string; connectedAt: Date; invalid: boolean; practice: boolean };

/** Store (or replace) a person's X connection. Both tokens are encrypted before they are written. */
export async function saveConnection(db: Db, encryptionKey: string, args: { orgId: string; userId: string } & XGrant) {
  await db.withOrg(args.orgId, (tx) =>
    tx.query(
      `insert into x_connections (org_id, user_id, x_user_id, username, name, access_token_enc, refresh_token_enc, scopes, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (org_id, user_id) do update set
         x_user_id = excluded.x_user_id, username = excluded.username, name = excluded.name, access_token_enc = excluded.access_token_enc,
         refresh_token_enc = excluded.refresh_token_enc, scopes = excluded.scopes, expires_at = excluded.expires_at, invalid = false, connected_at = now()`,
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
  const [row] = await tx.query<{ name: string; username: string; x_user_id: string; connected_at: Date; invalid: boolean }>(
    `select name, username, x_user_id, connected_at, invalid from x_connections where user_id = $1`,
    [userId],
  );
  if (!row) return null;
  return { name: row.name, username: row.username, connectedAt: new Date(row.connected_at), invalid: row.invalid, practice: row.x_user_id === PRACTICE_X_USER };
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
};

/** Renew this long before the access token runs out, so it does not lapse on the way to X. */
const RENEW_EARLY_MS = 60_000;

/**
 * Posts one approved post to the X account of the person who pressed the button (or scheduled it).
 * The once-only claim and the handling of an unclear answer are the shared core's (src/social/publish).
 * X's access token lasts two hours: when it has run out it is renewed first, and if that cannot be
 * done nothing was sent, so the post stays approved.
 */
export function publishPost(ctx: PublishCtx, who: { orgId: string; userId: string; email: string }, postId: string, now = new Date()): Promise<PublishOutcome> {
  return publish({ db: ctx.db, channel: X, dailyPosts: ctx.dailyPosts, practice: ctx.practice }, who, postId, now, async (tx) => {
    const [conn] = await tx.query<{ x_user_id: string; username: string; access_token_enc: string; refresh_token_enc: string | null; expires_at: Date; invalid: boolean }>(
      `select x_user_id, username, access_token_enc, refresh_token_enc, expires_at, invalid from x_connections where user_id = $1`,
      [who.userId],
    );
    if (!conn) return "not-connected";
    const practice = conn.x_user_id === PRACTICE_X_USER;
    if (conn.invalid && (!practice || ctx.practice)) return "expired";

    const accessToken = async (): Promise<string> => {
      if (practice || new Date(conn.expires_at).getTime() - RENEW_EARLY_MS > now.getTime()) return decrypt(conn.access_token_enc, ctx.encryptionKey);
      if (!conn.refresh_token_enc) throw new PostRejected(401, "The X sign-in has run out. Connect X again.", true);
      let fresh: XTokens;
      try {
        fresh = await ctx.refresh(decrypt(conn.refresh_token_enc, ctx.encryptionKey), now);
      } catch (err) {
        // X no longer accepts the sign-in: connect again. Anything else: X could not be reached. Either way nothing was posted.
        if (err instanceof XAuthError) throw new PostRejected(401, "X no longer accepts the sign-in. Connect X again.", true);
        throw new PostRejected(503, "X could not be reached to renew the sign-in. Nothing was posted; try again.");
      }
      await ctx.db.withOrg(who.orgId, (tx2) =>
        tx2.query(`update x_connections set access_token_enc = $2, refresh_token_enc = coalesce($3, refresh_token_enc), expires_at = $4 where user_id = $1`, [
          who.userId,
          encrypt(fresh.accessToken, ctx.encryptionKey),
          // X may hand out a new refresh token with each renewal; keep the newest.
          fresh.refreshToken ? encrypt(fresh.refreshToken, ctx.encryptionKey) : null,
          fresh.expiresAt,
        ]),
      );
      return fresh.accessToken;
    };

    return {
      practice,
      async send(text) {
        const { id } = await ctx.api.publish({ accessToken: await accessToken(), text, attempt: `${postId}-${now.getTime()}` });
        return { remoteId: id, url: postUrl(conn.username, id) };
      },
      async signInAgain(tx2) {
        await tx2.query(`update x_connections set invalid = true where user_id = $1`, [who.userId]);
      },
    };
  });
}
