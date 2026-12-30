import { getDeps } from "@/src/deps";
import { beginBatch, draftNext, finishBatch, markBatchFailed } from "@/src/linkedin/run";

/**
 * write each post on its own (one model call each) -> check it in code -> store it as a draft.
 * Nothing is posted. Every model call goes through the shared budget gate and ledger.
 */
export async function linkedinPostsWorkflow(orgId: string, batchId: string) {
  "use workflow";
  try {
    const wanted = await beginStep(orgId, batchId);
    let stoppedEarly: string | null = null;
    // One after another, so each draft knows the angles already taken.
    for (let position = 1; position <= wanted; position++) {
      const outcome = await draftStep(orgId, batchId, position);
      if (outcome !== "ok" && outcome !== "failed") {
        stoppedEarly = outcome;
        break;
      }
    }
    return await finishStep(orgId, batchId, stoppedEarly);
  } catch (err) {
    await failStep(orgId, batchId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

const ctx = (orgId: string, batchId: string) => {
  const { db, model, limits, prices } = getDeps();
  return { db, model, limits, prices, orgId, batchId };
};

async function beginStep(orgId: string, batchId: string) {
  "use step";
  return beginBatch(ctx(orgId, batchId));
}

async function draftStep(orgId: string, batchId: string, position: number) {
  "use step";
  return draftNext(ctx(orgId, batchId), position);
}

async function finishStep(orgId: string, batchId: string, stoppedEarly: string | null) {
  "use step";
  return finishBatch(ctx(orgId, batchId), stoppedEarly);
}

async function failStep(orgId: string, batchId: string, error: string) {
  "use step";
  await markBatchFailed({ db: getDeps().db, orgId, batchId }, error);
}
