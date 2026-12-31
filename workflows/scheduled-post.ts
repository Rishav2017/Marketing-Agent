import { sleep } from "workflow";
import { getDeps } from "@/src/deps";
import { firePost } from "@/src/schedule/posts";
import { POSTERS } from "@/src/social/posters";

/**
 * Waits until a post's time, then sends it. The wait is durable (it survives restarts and
 * costs nothing while waiting). Whether anything is sent is decided by the schedule's row
 * at that moment: a cancelled or replaced time does nothing. No model is involved.
 */
export async function scheduledPostWorkflow(orgId: string, scheduleId: string, runAt: string) {
  "use workflow";
  await sleep(new Date(runAt));
  return await fireStep(orgId, scheduleId);
}

async function fireStep(orgId: string, scheduleId: string) {
  "use step";
  return firePost(getDeps().db, orgId, scheduleId, new Date(), (channelId, who, postId) => POSTERS[channelId].publish(who, postId, undefined));
}
