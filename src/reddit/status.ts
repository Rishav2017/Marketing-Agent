import type { Tx } from "../db/client";
import { parseThreadLink } from "./links";

/**
 * What a person decided about a thread.
 * - new: found, nobody has looked at it.
 * - saved: worth replying to later.
 * - replied: someone replied, by hand, on Reddit. Markie posts nothing.
 * - dismissed: not worth it. Hidden from the lists and not rated again.
 */
export const THREAD_STATUSES = ["new", "saved", "replied", "dismissed"] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];
export const isThreadStatus = (s: unknown): s is ThreadStatus => (THREAD_STATUSES as readonly unknown[]).includes(s);

/** Still waiting for a decision or a reply. */
export const OPEN_STATUSES: readonly ThreadStatus[] = ["new", "saved"];

export type StatusChange = "ok" | "not-found" | "reply-link";

/**
 * Sets a thread's status under the caller's RLS. A reply link is optional and kept
 * only with "replied"; it must lead into this same thread, so a link to anywhere
 * else is refused instead of stored.
 */
export async function setThreadStatus(
  tx: Tx,
  threadId: string,
  status: ThreadStatus,
  by: string,
  replyLink = "",
): Promise<StatusChange> {
  const [thread] = await tx.query<{ external_id: string }>(`select external_id from reddit_threads where id = $1`, [threadId]);
  if (!thread) return "not-found";

  let replyUrl: string | null = null;
  if (status === "replied" && replyLink.trim()) {
    const link = parseThreadLink(replyLink);
    if (!link || link.externalId !== thread.external_id) return "reply-link";
    replyUrl = link.commentId ? `${link.url}_/${link.commentId}/` : link.url;
  }
  await tx.query(
    `update reddit_threads set status = $2, status_by = $3, status_at = now(), reply_url = $4 where id = $1`,
    [threadId, status, by, replyUrl],
  );
  return "ok";
}
