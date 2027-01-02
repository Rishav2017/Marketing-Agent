import type { Db } from "../db/client";
import type { Channel } from "./channel";

/**
 * Looking for an "unconfirmed" post on the network it was sent to. This only reads: it never
 * sends, and it never makes a post sendable again. A post that is found for certain is marked
 * posted; one that only looks alike is shown to a person; one that is not found stays
 * unconfirmed with a note, because a network's list of posts can lag behind.
 */
export type Found = { id: string; text: string };
export type Match = { kind: "exact"; id: string } | { kind: "fuzzy"; id: string } | { kind: "none" };

/** How much of the longer text a cut-off copy must cover to count as looking alike. */
const PREFIX_SHARE = 0.8;

/**
 * Compares what was sent with what the account posted since the attempt.
 * `strict` undoes only what the network is known to change (links, entities, spacing); `loose`
 * also drops case and punctuation. Exactly one strict match is certain. Anything less (several
 * strict matches, a loose match, a cut-off copy) is a likeness for a person to confirm.
 */
export function matchPost(sent: string, found: Found[], strict: (text: string) => string, loose: (text: string) => string): Match {
  const want = strict(sent);
  const same = found.filter((f) => strict(f.text) === want);
  if (same.length === 1) return { kind: "exact", id: same[0].id };
  if (same.length > 1) return { kind: "fuzzy", id: same[0].id };
  const wide = loose(sent);
  if (!wide) return { kind: "none" };
  const alike = found.find((f) => {
    const other = loose(f.text);
    if (!other) return false;
    if (other === wide) return true;
    const [short, long] = other.length < wide.length ? [other, wide] : [wide, other];
    return long.startsWith(short) && short.length >= long.length * PREFIX_SHARE;
  });
  return alike ? { kind: "fuzzy", id: alike.id } : { kind: "none" };
}

export type ReconcileOutcome = "posted" | "suggested" | "none" | "settled" | "unavailable" | "skipped";
export type Unconfirmed = { body: string; postedByUser: string; startedAt: Date };
export type Looked = { match: Match; urlOf: (id: string) => string | null };
export type ReconcileNote = { result: "none" | "suggested"; checkedAt: string; checks: number; url?: string | null; remoteId?: string };

/**
 * One look for one unconfirmed post. `look` asks the network, as the account that sent it, for
 * what that account posted since the attempt; it answers "unavailable" when it could not ask.
 */
export async function reconcilePost(
  ctx: { db: Db; channel: Channel },
  orgId: string,
  postId: string,
  now: Date,
  look: (post: Unconfirmed) => Promise<Looked | "unavailable">,
): Promise<ReconcileOutcome> {
  const { db, channel } = ctx;
  const [post] = await db.withOrg(orgId, (tx) =>
    tx.query<{ body: string; posted_by_user: string | null; publish_started_at: Date | null; posted_via: string | null }>(
      `select body, posted_by_user, publish_started_at, posted_via from ${channel.posts} where id = $1 and status = 'unconfirmed'`,
      [postId],
    ),
  );
  // A person settled it meanwhile, or it never was unconfirmed.
  if (!post) return "settled";
  // A practice post is nowhere on the network: there is nothing to look for.
  if (post.posted_via === "practice" || !post.posted_by_user || !post.publish_started_at) return "skipped";

  const looked = await look({ body: post.body, postedByUser: post.posted_by_user, startedAt: new Date(post.publish_started_at) });
  if (looked === "unavailable") return "unavailable";
  const { match, urlOf } = looked;

  if (match.kind === "exact") {
    const rows = await db.withOrg(orgId, (tx) =>
      tx.query<{ id: string }>(
        `update ${channel.posts}
            set status = 'posted', posted_via = 'api', remote_id = $2, post_url = $3, decided_by = $4, decided_at = now(),
                publish_error = null, publish_error_kind = null, reconcile = null, updated_at = now()
          where id = $1 and status = 'unconfirmed' returning id`,
        [postId, match.id, urlOf(match.id), `Markie (found on ${channel.name})`],
      ),
    );
    return rows.length ? "posted" : "settled";
  }

  const note = (checks: number): ReconcileNote =>
    match.kind === "fuzzy"
      ? { result: "suggested", checkedAt: now.toISOString(), checks, url: urlOf(match.id), remoteId: match.id }
      : { result: "none", checkedAt: now.toISOString(), checks };
  const rows = await db.withOrg(orgId, async (tx) => {
    const [{ checks }] = await tx.query<{ checks: number }>(`select coalesce((reconcile->>'checks')::int, 0) as checks from ${channel.posts} where id = $1`, [postId]);
    return tx.query<{ id: string }>(`update ${channel.posts} set reconcile = $2::text::jsonb, updated_at = now() where id = $1 and status = 'unconfirmed' returning id`, [
      postId,
      JSON.stringify(note(checks + 1)),
    ]);
  });
  if (!rows.length) return "settled";
  return match.kind === "fuzzy" ? "suggested" : "none";
}
