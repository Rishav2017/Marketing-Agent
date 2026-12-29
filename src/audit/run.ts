import type { Crawler } from "../tools/crawler";
import type { Db } from "../db/client";
import { analyse } from "./analyse";
import { issue } from "./issues";
import { CrawledPage, SiteInfo } from "./schemas";

type Ctx = { db: Db; crawler: Crawler; orgId: string; auditId: string };

async function loadAudit({ db, orgId, auditId }: Ctx) {
  const [audit] = await db.withOrg(orgId, (tx) =>
    tx.query<{ domain: string; max_pages: number; crawl_task_id: string | null; site_info: unknown }>(
      `select s.domain, a.max_pages, a.crawl_task_id, a.site_info
         from audits a join sites s on s.id = a.site_id where a.id = $1`,
      [auditId],
    ),
  );
  if (!audit) throw new Error(`audit ${auditId} not found`);
  return audit;
}

/** Start the crawl once. A retry reuses the task already recorded. */
export async function startCrawl(ctx: Ctx) {
  const audit = await loadAudit(ctx);
  if (audit.crawl_task_id) return;
  const { taskId } = await ctx.crawler.start(audit.domain, audit.max_pages);
  await ctx.db.withOrg(ctx.orgId, (tx) =>
    tx.query(`update audits set status = 'crawling', crawl_task_id = $2 where id = $1 and status <> 'stopped'`, [ctx.auditId, taskId]),
  );
}

/** Record crawl progress; returns true when the crawl is done. */
export async function checkCrawl(ctx: Ctx): Promise<boolean> {
  const audit = await loadAudit(ctx);
  const status = await ctx.crawler.status(audit.crawl_task_id!, audit.domain);
  await ctx.db.withOrg(ctx.orgId, (tx) =>
    tx.query(`update audits set pages_crawled = $2, site_info = $3::text::jsonb where id = $1`, [
      ctx.auditId,
      status.pagesCrawled,
      JSON.stringify(status.site),
    ]),
  );
  return status.finished;
}

/** Copy the crawled pages into our own table. */
export async function collectPages(ctx: Ctx) {
  const audit = await loadAudit(ctx);
  const pages = await ctx.crawler.pages(audit.crawl_task_id!);
  await ctx.db.withOrg(ctx.orgId, async (tx) => {
    await tx.query(`delete from crawled_pages where audit_id = $1`, [ctx.auditId]);
    await tx.query(
      `insert into crawled_pages (org_id, audit_id, url, status_code, data)
       select $1, $2, p->>'url', (p->>'statusCode')::int, p
         from jsonb_array_elements($3::text::jsonb) p
       on conflict (audit_id, url) do nothing`,
      [ctx.orgId, ctx.auditId, JSON.stringify(pages)],
    );
    await tx.query(`update audits set status = 'analysing', pages_crawled = $2 where id = $1 and status <> 'stopped'`, [
      ctx.auditId,
      pages.length,
    ]);
  });
}

/** Run every check over the stored pages and save findings and scores. */
export async function analyseAudit(ctx: Ctx) {
  const audit = await loadAudit(ctx);
  const rows = await ctx.db.withOrg(ctx.orgId, (tx) =>
    tx.query<{ data: unknown }>(`select data from crawled_pages where audit_id = $1`, [ctx.auditId]),
  );
  const pages = rows.map((r) => CrawledPage.parse(r.data));
  const site = SiteInfo.parse(audit.site_info ?? { domain: audit.domain, hasSitemap: null, hasRobotsTxt: null, hasSsl: null, redirectsHttpToHttps: null, returns404ForMissingPages: null });
  const result = analyse(pages, site);

  const findings = result.findings.map((f) => ({
    ...f,
    theme: issue(f.issueCode)!.theme,
    severity: issue(f.issueCode)!.severity,
  }));
  await ctx.db.withOrg(ctx.orgId, async (tx) => {
    await tx.query(`delete from audit_findings where audit_id = $1`, [ctx.auditId]);
    await tx.query(
      `insert into audit_findings (org_id, audit_id, theme, severity, issue_code, url, detail)
       select $1, $2, f->>'theme', f->>'severity', f->>'issueCode', f->>'url', coalesce(f->>'detail', '')
         from jsonb_array_elements($3::text::jsonb) f`,
      [ctx.orgId, ctx.auditId, JSON.stringify(findings)],
    );
    await tx.query(
      `update audits set status = 'completed', health_score = $2, theme_scores = $3::text::jsonb, completed_at = now()
        where id = $1 and status <> 'stopped'`,
      [ctx.auditId, result.healthScore, JSON.stringify(result.themeScores)],
    );
  });
  return { healthScore: result.healthScore, findings: findings.length, pages: pages.length };
}

/**
 * Stop an audit that is still working. Marks it stopped first, so a step that
 * is mid-flight cannot move it on, then tells the crawler to stop.
 * Returns the workflow run to cancel, or null if the audit was not running.
 */
export async function stopAudit(ctx: Ctx): Promise<{ workflowRunId: string | null } | null> {
  const [audit] = await ctx.db.withOrg(ctx.orgId, (tx) =>
    tx.query<{ crawl_task_id: string | null; workflow_run_id: string | null }>(
      `update audits set status = 'stopped' where id = $1 and status in ('queued', 'crawling', 'analysing')
       returning crawl_task_id, workflow_run_id`,
      [ctx.auditId],
    ),
  );
  if (!audit) return null;
  if (audit.crawl_task_id) await ctx.crawler.stop(audit.crawl_task_id).catch(() => {});
  return { workflowRunId: audit.workflow_run_id };
}
