import type { Db, Tx } from "../db/client";
import { rawCap, type Channel } from "./channel";

/**
 * Why a network refused a post, as something the app can act on. Worked out from the network's
 * status and error codes, never from the words of its message.
 */
export const REJECT_KINDS = ["rate_limited", "duplicate", "not_permitted", "sign_in", "invalid", "unavailable", "other"] as const;
export type RejectKind = (typeof REJECT_KINDS)[number];

/** The network said no. Nothing was posted, so trying again later is safe. */
export class PostRejected extends Error {
  public kind: RejectKind;
  /** For "rate_limited": when the network says posting may resume. */
  public retryAt: Date | null;
  constructor(
    public status: number,
    message: string,
    /** The stored sign-in is no longer accepted: the person has to connect again. */
    public signInNeeded = false,
    more: { kind?: RejectKind; retryAt?: Date | null } = {},
  ) {
    super(message);
    this.kind = more.kind ?? (signInNeeded ? "sign_in" : status === 429 ? "rate_limited" : "other");
    this.retryAt = more.retryAt ?? null;
  }
}

/** No clear answer (timeout, network, server error): the post may or may not be on the network. */
export class PostUnknown extends Error {}

export const SIMULATIONS = ["success", "refused", "no-answer"] as const;
export type Simulation = (typeof SIMULATIONS)[number];
export const isSimulation = (v: unknown): v is Simulation => (SIMULATIONS as readonly unknown[]).includes(v);

export type PublishOutcome = "posted" | "not-found" | "not-connected" | "expired" | "daily-cap" | "rate-limited" | "rejected" | "unconfirmed";

/** The connected account a post goes to. */
export type Account = {
  /** A practice connection: no account on the network at all. */
  practice: boolean;
  /** The network said posting may resume at this time. Before it nothing is claimed or sent. */
  limitedUntil?: Date | null;
  /**
   * Sends the text. Throws PostRejected for a clear no, anything else when the outcome is not known.
   * `limitedUntil` in the answer: this post went out, and the network says the next must wait until then.
   */
  send(text: string): Promise<{ remoteId: string; url: string | null; limitedUntil?: Date | null }>;
  /** Called when the network says posting must wait: remembers until when. */
  limited?(tx: Tx, until: Date): Promise<void>;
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
    // The network said when posting may resume. Until then nothing is claimed, so nothing is sent.
    if (account.limitedUntil && account.limitedUntil.getTime() > now.getTime()) return "rate-limited" as const;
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
          set status = 'posting', posted_by_user = $2, publish_started_at = $3, publish_error = null, publish_error_kind = null, reconcile = null, posted_via = $5, updated_at = now()
        where id = $1 and status = 'approved' and char_length(body) between 1 and $4
        returning body`,
      // Marked as practice from the claim on, so however it ends it is never taken for a real post.
      [postId, who.userId, now, rawCap(channel), ctx.practice ? "practice" : null],
    );
    return post ? { body: post.body, account } : ("not-found" as const);
  });
  if (typeof claim === "string") return claim;

  let sent: { remoteId: string; url: string | null; limitedUntil?: Date | null };
  try {
    sent = await claim.account.send(claim.body);
  } catch (err) {
    if (err instanceof PostRejected) {
      // A clear no: nothing was posted. Back to approved, with the network's reason.
      await db.withOrg(who.orgId, async (tx) => {
        await tx.query(
          `update ${channel.posts} set status = 'approved', posted_by_user = null, publish_started_at = null, posted_via = null, publish_error = $2, publish_error_kind = $3, updated_at = now()
            where id = $1 and status = 'posting'`,
          [postId, err.message.slice(0, 300), err.kind],
        );
        if (err.signInNeeded) await claim.account.signInAgain(tx, now);
        if (err.kind === "rate_limited" && err.retryAt && claim.account.limited) await claim.account.limited(tx, err.retryAt);
      });
      return err.signInNeeded ? "expired" : err.kind === "rate_limited" ? "rate-limited" : "rejected";
    }
    await db.withOrg(who.orgId, (tx) =>
      tx.query(`update ${channel.posts} set status = 'unconfirmed', publish_error = $2, updated_at = now() where id = $1 and status = 'posting'`, [
        postId,
        String((err as Error)?.message ?? `${channel.name} did not answer.`).slice(0, 300),
      ]),
    );
    return "unconfirmed";
  }

  await db.withOrg(who.orgId, async (tx) => {
    // This one went out; the network says the next must wait.
    if (sent.limitedUntil && claim.account.limited) await claim.account.limited(tx, sent.limitedUntil);
    await tx.query(
      `update ${channel.posts}
          set status = 'posted', posted_via = $5, remote_id = $2, post_url = $3, decided_by = $4, decided_at = now(), updated_at = now()
        where id = $1 and status = 'posting'`,
      // A practice post is nowhere on the network: no id, no link.
      [postId, ctx.practice ? null : sent.remoteId, ctx.practice ? null : sent.url, who.email, ctx.practice ? "practice" : "api"],
    );
  });
  return "posted";
}
