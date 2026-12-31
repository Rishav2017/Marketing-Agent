import type { Db, Tx } from "../db/client";
import { decrypt, encrypt } from "../google/crypto";
import { publishPost as publish, type PublishOutcome } from "../social/publish";
import { postUrl, type FacebookApi } from "../tools/facebook";
import { FACEBOOK } from "./channel";
import { listPages, PRACTICE_PAGE, PRACTICE_PAGE_NAME, type FacebookOAuthConfig, type FacebookPage } from "./oauth";

export type FacebookConnection =
  /** Signed in on Facebook, several Pages to choose from. */
  | { state: "choosing"; choices: { id: string; name: string }[] }
  | { state: "connected"; pageName: string; connectedAt: Date; practice: boolean; /** Facebook stopped accepting the sign-in. */ invalid: boolean };

const savePage = (tx: Tx, key: string, orgId: string, userId: string, page: FacebookPage) =>
  tx.query(
    `insert into facebook_connections (org_id, page_id, page_name, page_token_enc, connected_by)
     values ($1, $2, $3, $4, $5)
     on conflict (org_id) do update set
       page_id = excluded.page_id, page_name = excluded.page_name, page_token_enc = excluded.page_token_enc,
       user_token_enc = null, choices = '[]', invalid = false, connected_by = excluded.connected_by, connected_at = now()`,
    [orgId, page.id, page.name, encrypt(page.token, key), userId],
  );

/**
 * After the Facebook sign-in. One Page: it is connected. Several: the person's token is kept
 * (encrypted) only until they choose, and the choices are stored without any token.
 */
export async function beginConnection(db: Db, key: string, args: { orgId: string; userId: string; userToken: string; pages: FacebookPage[] }): Promise<"connected" | "choose"> {
  if (args.pages.length === 0) throw new Error("no Pages to connect");
  return db.withOrg(args.orgId, async (tx) => {
    if (args.pages.length === 1) {
      await savePage(tx, key, args.orgId, args.userId, args.pages[0]);
      return "connected";
    }
    await tx.query(
      `insert into facebook_connections (org_id, user_token_enc, choices, connected_by)
       values ($1, $2, $3::text::jsonb, $4)
       on conflict (org_id) do update set
         page_id = null, page_name = null, page_token_enc = null, user_token_enc = excluded.user_token_enc,
         choices = excluded.choices, invalid = false, connected_by = excluded.connected_by, connected_at = now()`,
      [args.orgId, encrypt(args.userToken, key), JSON.stringify(args.pages.map((p) => ({ id: p.id, name: p.name }))), args.userId],
    );
    return "choose";
  });
}

/** The person picked one of the Pages offered. Its token is fetched afresh; theirs is then forgotten. */
export async function choosePage(db: Db, cfg: FacebookOAuthConfig, key: string, who: { orgId: string; userId: string }, pageId: string): Promise<"connected" | "not-found"> {
  const pending = await db.withOrg(who.orgId, async (tx) => {
    const [row] = await tx.query<{ user_token_enc: string | null; choices: { id: string }[] }>(
      `select user_token_enc, choices from facebook_connections where page_id is null`,
    );
    return row?.user_token_enc && row.choices.some((c) => c.id === pageId) ? row.user_token_enc : null;
  });
  if (!pending) return "not-found";
  const page = (await listPages(cfg, decrypt(pending, key))).find((p) => p.id === pageId);
  if (!page) return "not-found";
  await db.withOrg(who.orgId, (tx) => savePage(tx, key, who.orgId, who.userId, page));
  return "connected";
}

/** Practice mode: a pretend Page, with nothing behind it. */
export async function savePracticeConnection(db: Db, key: string, who: { orgId: string; userId: string }) {
  await db.withOrg(who.orgId, (tx) => savePage(tx, key, who.orgId, who.userId, { id: PRACTICE_PAGE, name: PRACTICE_PAGE_NAME, token: "practice" }));
}

/** The organisation's connection. Never a token. */
export async function getConnection(tx: Tx): Promise<FacebookConnection | null> {
  const [row] = await tx.query<{ page_id: string | null; page_name: string | null; choices: { id: string; name: string }[]; invalid: boolean; connected_at: Date }>(
    `select page_id, page_name, choices, invalid, connected_at from facebook_connections`,
  );
  if (!row) return null;
  if (!row.page_id) return { state: "choosing", choices: row.choices };
  return { state: "connected", pageName: row.page_name ?? "your Facebook Page", connectedAt: new Date(row.connected_at), practice: row.page_id === PRACTICE_PAGE, invalid: row.invalid };
}

/** Forget every token. The person can also remove Markie from their Facebook settings. */
export async function removeConnection(tx: Tx) {
  await tx.query(`delete from facebook_connections`);
}

type PublishCtx = {
  db: Db;
  api: FacebookApi;
  encryptionKey: string;
  dailyPosts: number;
  /** Practice mode: `api` sends nothing, and the post is recorded as a practice post without a link. */
  practice?: boolean;
};

/**
 * Posts one approved post to the organisation's Facebook Page.
 * The once-only claim and the handling of an unclear answer are the shared core's (src/social/publish).
 */
export function publishPost(ctx: PublishCtx, who: { orgId: string; userId: string; email: string }, postId: string, now = new Date()): Promise<PublishOutcome> {
  return publish({ db: ctx.db, channel: FACEBOOK, dailyPosts: ctx.dailyPosts, practice: ctx.practice }, who, postId, now, async (tx) => {
    const [conn] = await tx.query<{ page_id: string; page_token_enc: string; invalid: boolean }>(
      `select page_id, page_token_enc, invalid from facebook_connections where page_id is not null`,
    );
    if (!conn) return "not-connected";
    const practice = conn.page_id === PRACTICE_PAGE;
    if (conn.invalid && (!practice || ctx.practice)) return "expired";
    return {
      practice,
      async send(text) {
        const { id } = await ctx.api.publish({ pageToken: decrypt(conn.page_token_enc, ctx.encryptionKey), pageId: conn.page_id, text });
        return { remoteId: id, url: postUrl(id) };
      },
      async signInAgain(tx2) {
        await tx2.query(`update facebook_connections set invalid = true`);
      },
    };
  });
}
