import { sleep } from "workflow";
import { analyseAudit, checkCrawl, collectPages, startCrawl } from "@/src/audit/run";
import { getDeps } from "@/src/deps";

// 90 checks, 20 seconds apart: give a crawl up to 30 minutes.
const MAX_CRAWL_CHECKS = 90;

/**
 * crawl the site -> wait for the crawl -> store pages -> run checks.
 * The wait is a durable sleep: nothing is held open while the crawl runs.
 * If the crawl is still going at the time limit, the pages crawled so far are audited.
 */
export async function seoAuditWorkflow(orgId: string, auditId: string) {
  "use workflow";
  try {
    await startCrawlStep(orgId, auditId);
    for (let i = 0; i < MAX_CRAWL_CHECKS; i++) {
      if (await checkCrawlStep(orgId, auditId)) break;
      await sleep("20s");
    }
    await collectPagesStep(orgId, auditId);
    return await analyseStep(orgId, auditId);
  } catch (err) {
    await markAuditFailedStep(orgId, auditId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

const ctx = (orgId: string, auditId: string) => {
  const { db, crawler } = getDeps();
  return { db, crawler, orgId, auditId };
};

async function startCrawlStep(orgId: string, auditId: string) {
  "use step";
  await startCrawl(ctx(orgId, auditId));
}

async function checkCrawlStep(orgId: string, auditId: string) {
  "use step";
  return checkCrawl(ctx(orgId, auditId));
}

async function collectPagesStep(orgId: string, auditId: string) {
  "use step";
  await collectPages(ctx(orgId, auditId));
}

async function analyseStep(orgId: string, auditId: string) {
  "use step";
  return analyseAudit(ctx(orgId, auditId));
}

async function markAuditFailedStep(orgId: string, auditId: string, error: string) {
  "use step";
  await getDeps().db.withOrg(orgId, (tx) =>
    tx.query(`update audits set status = 'failed', error = $2 where id = $1 and status <> 'stopped'`, [auditId, error]),
  );
}
