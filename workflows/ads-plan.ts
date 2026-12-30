import { finishPlan, keywordStep, markPlanFailed, seedStep, writeStep } from "@/src/ads/run";
import { getDeps } from "@/src/deps";

/**
 * choose search terms (one model call) -> look up what people search and what a click costs
 * (keyword data, no model) -> sort keywords into ad groups and write each ad (one model call),
 * held to Google's limits in code. Nothing is sent to any ad account.
 */
export async function adsPlanWorkflow(orgId: string, planId: string) {
  "use workflow";
  try {
    let stopped: string | null = null;
    const seeded = await seeds(orgId, planId);
    if (seeded !== "ok") stopped = seeded;
    if (!stopped) {
      await keywords(orgId, planId);
      const written = await write(orgId, planId);
      if (written !== "ok") stopped = written;
    }
    await finish(orgId, planId, stopped);
  } catch (err) {
    await fail(orgId, planId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

const ctx = (orgId: string, planId: string) => {
  const { db, model, seoData, limits, prices } = getDeps();
  return { db, model, seoData, limits, prices, orgId, planId };
};

async function seeds(orgId: string, planId: string) {
  "use step";
  return seedStep(ctx(orgId, planId));
}

async function keywords(orgId: string, planId: string) {
  "use step";
  return keywordStep(ctx(orgId, planId));
}

async function write(orgId: string, planId: string) {
  "use step";
  return writeStep(ctx(orgId, planId));
}

async function finish(orgId: string, planId: string, stopped: string | null) {
  "use step";
  await finishPlan(ctx(orgId, planId), stopped);
}

async function fail(orgId: string, planId: string, error: string) {
  "use step";
  await markPlanFailed({ db: getDeps().db, orgId, planId }, error);
}
