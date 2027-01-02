import { sleep } from "workflow";
import { getDeps } from "@/src/deps";
import { firePost } from "@/src/schedule/posts";
import { POSTERS } from "@/src/social/posters";
import type { ChannelId } from "@/src/social/channel";
import { RECONCILE_WAITS, reconcileStep } from "./reconcile-post";

/**
 * Waits until a post's time, then sends it. The wait is durable (it survives restarts and
 * costs nothing while waiting). Whether anything is sent is decided by the schedule's row
 * at that moment: a cancelled or replaced time does nothing. No model is involved.
 *
 * A network's rate limit is waited out once, until the time the network gave; a second limit is
 * told to a person. When the network gave no clear answer, the post is looked for there
 * (read-only) a few times; it is never sent again.
 */
export async function scheduledPostWorkflow(orgId: string, scheduleId: string, runAt: string) {
  "use workflow";
  await sleep(new Date(runAt));
  let fired = await fireStep(orgId, scheduleId);
  if (fired.retryAt) {
    await sleep(new Date(fired.retryAt));
    fired = await fireStep(orgId, scheduleId);
  }
  if (fired.outcome === "unclear" && fired.channel && fired.postId) {
    for (const wait of RECONCILE_WAITS) {
      await sleep(wait);
      const found = await reconcileStep(orgId, fired.channel, fired.postId);
      if (found !== "none" && found !== "unavailable") break;
    }
  }
  return fired.outcome;
}

async function fireStep(orgId: string, scheduleId: string): Promise<{ outcome: string; retryAt?: string; channel?: ChannelId; postId?: string }> {
  "use step";
  const { db } = getDeps();
  const result = await firePost(
    db,
    orgId,
    scheduleId,
    new Date(),
    (channelId, who, postId) => POSTERS[channelId].publish(who, postId, undefined),
    async (channelId, who) => (await POSTERS[channelId].limitedUntil?.(who)) ?? null,
  );
  if (typeof result !== "string") return { outcome: "retry", retryAt: result.retryAt.toISOString() };
  if (result !== "unclear") return { outcome: result };
  const [row] = await db.withOrg(orgId, (tx) => tx.query<{ channel: ChannelId; post_id: string }>(`select channel, post_id from scheduled_posts where id = $1`, [scheduleId]));
  // Only a network that can be looked at is waited for: for the others the workflow ends here.
  if (!row || !POSTERS[row.channel].reconcile) return { outcome: result };
  return { outcome: result, channel: row.channel, postId: row.post_id };
}
