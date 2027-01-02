import { sleep } from "workflow";
import { POSTERS } from "@/src/social/posters";
import type { ChannelId } from "@/src/social/channel";

/** After an unclear answer the post is looked for this long after it, three times in all. */
export const RECONCILE_WAITS = ["1m", "4m", "25m"] as const;

/**
 * Started when a network gave no clear answer to "Post now". It looks on the network for the post
 * (read-only) after 1, 5 and 30 minutes and stops as soon as the matter is settled: found for
 * certain (marked posted), a likeness for a person to confirm, or a person settled it themselves.
 * It never sends anything, and a post that is not found stays unconfirmed.
 */
export async function reconcilePostWorkflow(orgId: string, channelId: ChannelId, postId: string) {
  "use workflow";
  let last = "none";
  for (const wait of RECONCILE_WAITS) {
    await sleep(wait);
    last = await reconcileStep(orgId, channelId, postId);
    if (last !== "none" && last !== "unavailable") break;
  }
  return last;
}

export async function reconcileStep(orgId: string, channelId: ChannelId, postId: string): Promise<string> {
  "use step";
  const poster = POSTERS[channelId];
  return poster.reconcile ? poster.reconcile(orgId, postId) : "skipped";
}
