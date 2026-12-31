import type { Db, Tx } from "../db/client";
import { rawCap, type Channel } from "./channel";

/** The network said no. Nothing was posted, so trying again later is safe. */
export class PostRejected extends Error {
  constructor(
    public status: number,
    message: string,
    /** The stored sign-in is no longer accepted: the person has to connect again. */
    public signInNeeded = false,
  ) {
    super(message);
  }
}

/** No clear answer (timeout, network, server error): the post may or may not be on the network. */
export class PostUnknown extends Error {}

export const SIMULATIONS = ["success", "refused", "no-answer"] as const;
export type Simulation = (typeof SIMULATIONS)[number];
export const isSimulation = (v: unknown): v is Simulation => (SIMULATIONS as readonly unknown[]).includes(v);

export type PublishOutcome = "posted" | "not-found" | "not-connected" | "expired" | "daily-cap" | "rejected" | "unconfirmed";

/** The connected account a post goes to. */
export type Account = {
  /** A practice connection: no account on the network at all. */
  practice: boolean;
  /** Sends the text. Throws PostRejected for a clear no, anything else when the outcome is not known. */
  send(text: string): Promise<{ remoteId: string; url: string | null }>;
  /** Called when the network no longer accepts the stored sign-in. */
  signInAgain(tx: Tx, now: Date): Promise<void>;
};

type PublishCtx = {
  db: Db;
  channel: Channel;
  dailyPosts: number;
  /** Practice mode: nothing is sent, and the post is recorded as a practice post without a link. */
  practice?: boolean;
};

/**
 * Posts one approved post to the connected account.
 *
 * It sends exactly the stored text and uses no model. The post is claimed first
 * ("posting"), so it can go out once: a second press, or the same press arriving
 * twice, finds nothing to claim. When the network's answer is not clear the post is
 * left "unconfirmed" for a person to settle, and never sent again from here.
 */
export async function publishPost(
  ctx: PublishCtx,
  who: { orgId: string; userId: string; email: string },
  postId: string,
  now: Date,
  findAccount: (tx: Tx) => Promise<Account | "not-connected" | "expired">,
): Promise<PublishOutcome> {
  const { db, channel } = ctx;
  const claim = await db.withOrg(who.orgId, async (tx) => {
    const account = await findAccount(tx);
    if (typeof account === "string") return account;
    // A practice connection is no real account: outside practice mode it connects nothing.
    if (account.practice && !ctx.practice) return "not-connected" as const;
    // Everything sent or tried through Markie in the past day: by this person, or to the organisation's Page.
    const [{ n }] = await tx.query<{ n: number }>(
      `select count(*)::int as n from ${channel.posts}
        where ($1::boolean or posted_by_user = $2) and publish_started_at > $3::timestamptz - interval '24 hours'
          and (posted_via in ('api', 'practice') or status in ('posting', 'unconfirmed'))`,
      [channel.capBy === "org", who.userId, now],
    );
    if (n >= ctx.dailyPosts) return "daily-cap" as const;
    const [post] = await tx.query<{ body: string }>(
      `update ${channel.posts}
          set status = 'posting', posted_by_user = $2, publish_started_at = $3, publish_error = null, posted_via = $5, updated_at = now()
        where id = $1 and status = 'approved' and char_length(body) between 1 and $4
        returning body`,
      // Marked as practice from the claim on, so however it ends it is never taken for a real post.
      [postId, who.userId, now, rawCap(channel), ctx.practice ? "practice" : null],
    );
    return post ? { body: post.body, account } : ("not-found" as const);
  });
  if (typeof claim === "string") return claim;

  let sent: { remoteId: string; url: string | null };
  try {
    sent = await claim.account.send(claim.body);
  } catch (err) {
    if (err instanceof PostRejected) {
      // A clear no: nothing was posted. Back to approved, with the network's reason.
      await db.withOrg(who.orgId, async (tx) => {
        await tx.query(
          `update ${channel.posts} set status = 'approved', posted_by_user = null, publish_started_at = null, posted_via = null, publish_error = $2, updated_at = now()
            where id = $1 and status = 'posting'`,
          [postId, err.message.slice(0, 300)],
        );
        if (err.signInNeeded) await claim.account.signInAgain(tx, now);
      });
      return err.signInNeeded ? "expired" : "rejected";
    }
    await db.withOrg(who.orgId, (tx) =>
      tx.query(`update ${channel.posts} set status = 'unconfirmed', publish_error = $2, updated_at = now() where id = $1 and status = 'posting'`, [
        postId,
        String((err as Error)?.message ?? `${channel.name} did not answer.`).slice(0, 300),
      ]),
    );
    return "unconfirmed";
  }

  await db.withOrg(who.orgId, (tx) =>
    tx.query(
      `update ${channel.posts}
          set status = 'posted', posted_via = $5, remote_id = $2, post_url = $3, decided_by = $4, decided_at = now(), updated_at = now()
        where id = $1 and status = 'posting'`,
      // A practice post is nowhere on the network: no id, no link.
      [postId, ctx.practice ? null : sent.remoteId, ctx.practice ? null : sent.url, who.email, ctx.practice ? "practice" : "api"],
    ),
  );
  return "posted";
}
