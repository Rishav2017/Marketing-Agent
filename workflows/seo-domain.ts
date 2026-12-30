import { getDeps } from "@/src/deps";
import { fetchReport, markReportFailed } from "@/src/seo/domain";

/** Fetch what a domain ranks for and store it as one report. No model is used. */
export async function seoDomainWorkflow(orgId: string, reportId: string) {
  "use workflow";
  try {
    await fetchStep(orgId, reportId);
  } catch (err) {
    await failStep(orgId, reportId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

async function fetchStep(orgId: string, reportId: string) {
  "use step";
  const { db, seoData } = getDeps();
  await fetchReport({ db, seoData, orgId, reportId });
}

async function failStep(orgId: string, reportId: string, error: string) {
  "use step";
  await markReportFailed({ db: getDeps().db, orgId, reportId }, error);
}
