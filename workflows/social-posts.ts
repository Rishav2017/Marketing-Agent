import { getDeps } from "@/src/deps";
import { channelOf } from "@/src/social/channels";
import { beginBatch, draftNext, finishBatch, markBatchFailed } from "@/src/social/run";

/**
 * The same for every network Markie writes posts for (LinkedIn, Facebook):
 * write each post on its own (one model call each) -> check it in code -> store it as a draft.
 * Nothing is posted. Every model call goes through the shared budget gate and ledger.
 */
export async function socialPostsWorkflow(channelId: string, orgId: string, batchId: string) {
  "use workflow";
  try {
    const wanted = await beginStep(channelId, orgId, batchId);
    let stoppedEarly: string | null = null;
    // One after another, so each draft knows the angles already taken.
    for (let position = 1; position <= wanted; position++) {
      const outcome = await draftStep(channelId, orgId, batchId, position);
      if (outcome !== "ok" && outcome !== "failed") {
        stoppedEarly = outcome;
        break;
      }
    }
    return await finishStep(channelId, orgId, batchId, stoppedEarly);
  } catch (err) {
    await failStep(channelId, orgId, batchId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

const ctx = (channelId: string, orgId: string, batchId: string) => {
  const { db, model, limits, prices } = getDeps();
  return { db, model, limits, prices, orgId, batchId, channel: channelOf(channelId) };
};

async function beginStep(channelId: string, orgId: string, batchId: string) {
  "use step";
  return beginBatch(ctx(channelId, orgId, batchId));
}

async function draftStep(channelId: string, orgId: string, batchId: string, position: number) {
  "use step";
  return draftNext(ctx(channelId, orgId, batchId), position);
}

async function finishStep(channelId: string, orgId: string, batchId: string, stoppedEarly: string | null) {
  "use step";
  return finishBatch(ctx(channelId, orgId, batchId), stoppedEarly);
}

async function failStep(channelId: string, orgId: string, batchId: string, error: string) {
  "use step";
  await markBatchFailed({ db: getDeps().db, orgId, batchId, channel: channelOf(channelId) }, error);
}
