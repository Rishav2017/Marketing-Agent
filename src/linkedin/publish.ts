import type { Db, Tx } from "../db/client";
import { decrypt, encrypt } from "../google/crypto";
import { publishPost as publish, type PublishOutcome } from "../social/publish";
import { postUrl, type LinkedInApi } from "../tools/linkedin";
import { LINKEDIN } from "./channel";
import { PRACTICE_MEMBER, type LinkedInGrant } from "./oauth";

export type LinkedInConnection = { memberName: string; connectedAt: Date; expiresAt: Date; expired: boolean; practice: boolean };

/** Store (or replace) a person's LinkedIn connection. The token is encrypted before it is written. */
export async function saveConnection(db: Db, encryptionKey: string, args: { orgId: string; userId: string } & LinkedInGrant) {
  await db.withOrg(args.orgId, (tx) =>
    tx.query(
      `insert into linkedin_connections (org_id, user_id, member_sub, member_name, access_token_enc, scopes, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (org_id, user_id) do update set
         member_sub = excluded.member_sub, member_name = excluded.member_name, access_token_enc = excluded.access_token_enc,
         scopes = excluded.scopes, expires_at = excluded.expires_at, connected_at = now()`,
      [args.orgId, args.userId, args.memberSub, args.memberName, encrypt(args.accessToken, encryptionKey), args.scopes.join(" "), args.expiresAt],
    ),
  );
}

/** The signed-in person's own connection. Never the token. */
export async function getConnection(tx: Tx, userId: string, now = new Date()): Promise<LinkedInConnection | null> {
  const [row] = await tx.query<{ member_name: string; member_sub: string; connected_at: Date; expires_at: Date }>(
    `select member_name, member_sub, connected_at, expires_at from linkedin_connections where user_id = $1`,
    [userId],
  );
  if (!row) return null;
  const expiresAt = new Date(row.expires_at);
  return {
    memberName: row.member_name,
    connectedAt: new Date(row.connected_at),
    expiresAt,
    expired: expiresAt.getTime() <= now.getTime(),
    practice: row.member_sub === PRACTICE_MEMBER,
  };
}

/** Forget the token. LinkedIn documents no way to revoke it from here; it also lapses on its own. */
export async function removeConnection(tx: Tx, userId: string) {
  await tx.query(`delete from linkedin_connections where user_id = $1`, [userId]);
}

export type { PublishOutcome } from "../social/publish";

type PublishCtx = {
  db: Db;
  api: LinkedInApi;
  encryptionKey: string;
  dailyPosts: number;
  /** Practice mode: `api` sends nothing, and the post is recorded as a practice post without a link. */
  practice?: boolean;
};

/**
 * Posts one approved post to the LinkedIn account of the person who pressed the button.
 * The once-only claim and the handling of an unclear answer are the shared core's (src/social/publish).
 */
export function publishPost(ctx: PublishCtx, who: { orgId: string; userId: string; email: string }, postId: string, now = new Date()): Promise<PublishOutcome> {
  return publish({ db: ctx.db, channel: LINKEDIN, dailyPosts: ctx.dailyPosts, practice: ctx.practice }, who, postId, now, async (tx) => {
    const [conn] = await tx.query<{ member_sub: string; access_token_enc: string; expires_at: Date }>(
      `select member_sub, access_token_enc, expires_at from linkedin_connections where user_id = $1`,
      [who.userId],
    );
    if (!conn) return "not-connected";
    const practice = conn.member_sub === PRACTICE_MEMBER;
    if (!practice || ctx.practice) {
      if (new Date(conn.expires_at).getTime() <= now.getTime()) return "expired";
    }
    return {
      practice,
      async send(text) {
        const { urn } = await ctx.api.publish({ accessToken: decrypt(conn.access_token_enc, ctx.encryptionKey), memberSub: conn.member_sub, text });
        return { remoteId: urn, url: postUrl(urn) };
      },
      async signInAgain(tx2, at) {
        await tx2.query(`update linkedin_connections set expires_at = $2 where user_id = $1`, [who.userId, at]);
      },
    };
  });
}
