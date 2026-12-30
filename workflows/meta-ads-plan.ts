import { writeAdsStep } from "@/src/ads/meta/run";
import { finishPlan, markPlanFailed } from "@/src/ads/run";
import { getDeps } from "@/src/deps";

/**
 * write the ad's text in a few variations (one model call), held to Meta's recommended lengths
 * in code. The image comes from a person afterwards. Nothing is sent to any ad account.
 */
export async function metaAdsPlanWorkflow(orgId: string, planId: string) {
  "use workflow";
  try {
    const written = await write(orgId, planId);
    await finish(orgId, planId, written === "ok" ? null : written);
  } catch (err) {
    await fail(orgId, planId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

async function write(orgId: string, planId: string) {
  "use step";
  const { db, model, limits, prices } = getDeps();
  return writeAdsStep({ db, model, limits, prices, orgId, planId });
}

async function finish(orgId: string, planId: string, stopped: string | null) {
  "use step";
  await finishPlan({ db: getDeps().db, orgId, planId }, stopped);
}

async function fail(orgId: string, planId: string, error: string) {
  "use step";
  await markPlanFailed({ db: getDeps().db, orgId, planId }, error);
}
