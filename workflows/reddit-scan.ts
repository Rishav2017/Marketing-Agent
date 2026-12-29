import { getDeps } from "@/src/deps";
import {
  beginScan,
  countThreads,
  finishScan,
  markScanFailed,
  MAX_FAILURES_IN_A_ROW,
  MAX_SCORED,
  runSearch,
  scoreNext,
} from "@/src/reddit/run";

// Searches run a few at a time: each takes up to a minute at the search provider.
const SEARCHES_AT_ONCE = 4;

/**
 * run the searches (Google for a ranking scan, the research source for a fresh one)
 * -> store the Reddit threads -> rate each thread on its own -> score in code.
 * Nothing is posted and Reddit is never contacted. Every model call goes through the
 * shared budget gate and ledger.
 */
export async function redditScanWorkflow(orgId: string, scanId: string) {
  "use workflow";
  try {
    const searches = await beginStep(orgId, scanId);
    for (let i = 0; i < searches; i += SEARCHES_AT_ONCE) {
      const batch = Array.from({ length: Math.min(SEARCHES_AT_ONCE, searches - i) }, (_, j) => i + j);
      await Promise.all(batch.map((index) => searchStep(orgId, scanId, index)));
    }
    await countStep(orgId, scanId);

    let stoppedEarly: string | null = null;
    let failuresInARow = 0;
    for (let i = 0; i < MAX_SCORED; i++) {
      const outcome = await scoreNextStep(orgId, scanId);
      if (outcome === "done") break;
      if (outcome === "more") failuresInARow = 0;
      else if (outcome !== "failed") stoppedEarly = outcome;
      // The model is unreachable: stop instead of spending minutes failing on every thread.
      else if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) stoppedEarly = "model_unavailable";
      if (stoppedEarly) break;
    }
    return await finishStep(orgId, scanId, stoppedEarly);
  } catch (err) {
    await failStep(orgId, scanId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

const ctx = (orgId: string, scanId: string) => {
  const { db, model, threadSearch, threadResearch, limits, prices } = getDeps();
  return { db, model, threadSearch, threadResearch, limits, prices, orgId, scanId };
};

async function beginStep(orgId: string, scanId: string) {
  "use step";
  return beginScan(ctx(orgId, scanId));
}

async function searchStep(orgId: string, scanId: string, index: number) {
  "use step";
  await runSearch(ctx(orgId, scanId), index);
}

async function countStep(orgId: string, scanId: string) {
  "use step";
  return countThreads(ctx(orgId, scanId));
}

async function scoreNextStep(orgId: string, scanId: string) {
  "use step";
  return scoreNext(ctx(orgId, scanId));
}

async function finishStep(orgId: string, scanId: string, stoppedEarly: string | null) {
  "use step";
  return finishScan(ctx(orgId, scanId), stoppedEarly);
}

async function failStep(orgId: string, scanId: string, error: string) {
  "use step";
  await markScanFailed({ db: getDeps().db, orgId, scanId }, error);
}
