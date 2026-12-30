import type { Db, Tx } from "../db/client";
import { decrypt, encrypt } from "../google/crypto";
import { LinkedInRejected, postUrl, type LinkedInApi } from "./api";
import { MAX_POST_CHARS } from "./draft";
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

export type PublishOutcome = "posted" | "not-found" | "not-connected" | "expired" | "daily-cap" | "rejected" | "unconfirmed";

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
 *
 * It sends exactly the stored text and uses no model. The post is claimed first
 * ("posting"), so it can go out once: a second press, or the same press arriving
 * twice, finds nothing to claim. When LinkedIn's answer is not clear the post is
 * left "unconfirmed" for a person to settle, and never sent again from here.
 */
export async function publishPost(ctx: PublishCtx, who: { orgId: string; userId: string; email: string }, postId: string, now = new Date()): Promise<PublishOutcome> {
  const { db } = ctx;
  const claim = await db.withOrg(who.orgId, async (tx) => {
    const [conn] = await tx.query<{ member_sub: string; access_token_enc: string; expires_at: Date }>(
      `select member_sub, access_token_enc, expires_at from linkedin_connections where user_id = $1`,
      [who.userId],
    );
    if (!conn) return "not-connected" as const;
    // A practice connection is no LinkedIn account: outside practice mode it connects nothing.
    if (conn.member_sub === PRACTICE_MEMBER && !ctx.practice) return "not-connected" as const;
    if (new Date(conn.expires_at).getTime() <= now.getTime()) return "expired" as const;
    // Everything this person sent or tried to send through Markie in the past day.
    const [{ n }] = await tx.query<{ n: number }>(
      `select count(*)::int as n from linkedin_posts
        where posted_by_user = $1 and publish_started_at > $2::timestamptz - interval '24 hours'
          and (posted_via in ('api', 'practice') or status in ('posting', 'unconfirmed'))`,
      [who.userId, now],
    );
    if (n >= ctx.dailyPosts) return "daily-cap" as const;
    const [post] = await tx.query<{ body: string }>(
      `update linkedin_posts
          set status = 'posting', posted_by_user = $2, publish_started_at = $3, publish_error = null, posted_via = $5, updated_at = now()
        where id = $1 and status = 'approved' and char_length(body) between 1 and $4
        returning body`,
      // Marked as practice from the claim on, so however it ends it is never taken for a real post.
      [postId, who.userId, now, MAX_POST_CHARS, ctx.practice ? "practice" : null],
    );
    return post ? { body: post.body, memberSub: conn.member_sub, sealed: conn.access_token_enc } : ("not-found" as const);
  });
  if (typeof claim === "string") return claim;

  let urn: string;
  try {
    ({ urn } = await ctx.api.publish({ accessToken: decrypt(claim.sealed, ctx.encryptionKey), memberSub: claim.memberSub, text: claim.body }));
  } catch (err) {
    if (err instanceof LinkedInRejected) {
      // A clear no: nothing was posted. Back to approved, with LinkedIn's reason.
      await db.withOrg(who.orgId, async (tx) => {
        await tx.query(
          `update linkedin_posts set status = 'approved', posted_by_user = null, publish_started_at = null, posted_via = null, publish_error = $2, updated_at = now()
            where id = $1 and status = 'posting'`,
          [postId, err.message.slice(0, 300)],
        );
        if (err.signInNeeded) await tx.query(`update linkedin_connections set expires_at = $2 where user_id = $1`, [who.userId, now]);
      });
      return err.signInNeeded ? "expired" : "rejected";
    }
    await db.withOrg(who.orgId, (tx) =>
      tx.query(`update linkedin_posts set status = 'unconfirmed', publish_error = $2, updated_at = now() where id = $1 and status = 'posting'`, [
        postId,
        String((err as Error)?.message ?? "LinkedIn did not answer.").slice(0, 300),
      ]),
    );
    return "unconfirmed";
  }

  await db.withOrg(who.orgId, (tx) =>
    tx.query(
      `update linkedin_posts
          set status = 'posted', posted_via = $5, linkedin_urn = $2, post_url = $3, decided_by = $4, decided_at = now(), updated_at = now()
        where id = $1 and status = 'posting'`,
      // A practice post is nowhere on LinkedIn: no id, no link.
      [postId, ctx.practice ? null : urn, ctx.practice ? null : postUrl(urn), who.email, ctx.practice ? "practice" : "api"],
    ),
  );
  return "posted";
}
