import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { env } from "@/src/env";
import { ARTICLE_ISSUES, suggestArticle } from "@/src/handoffs/audit-to-article";
import { seoAuditWorkflow } from "@/workflows/seo-audit";

/** "https://www.Example.com/path" -> "example.com". Returns null if it is not a plausible domain. */
export function toDomain(input: string): string | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;
  try {
    const host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.replace(/^www\./, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Accepts a URL or a bare domain and yields the clean domain; anything else is invalid. */
export const AuditInput = z.object({
  domain: z.string().transform(toDomain).pipe(z.string()),
});
export type AuditInput = z.infer<typeof AuditInput>;

const statusPath = (id: string) => `/audits/${id}`;

export const seoAudit = defineCapability<AuditInput>({
  contractVersion: CONTRACT_VERSION,
  id: "seo-audit",
  title: "Site audit",
  summary: "Crawls a site, runs the crawlability and on-page checks, and scores its health. Uses no model.",
  inputSchema: AuditInput,
  requiredTools: ["crawler"],
  requiredScopes: [],
  entity: "audits",
  statusPath,

  /** The latest finished audit of each site, and its findings that an article can answer. */
  async results(tx) {
    const audits = await tx.query<{ id: string; domain: string; health_score: number | null; completed_at: Date }>(
      `select distinct on (a.site_id) a.id, s.domain, a.health_score, a.completed_at
         from audits a join sites s on s.id = a.site_id
        where a.status = 'completed' and a.completed_at is not null
        order by a.site_id, a.completed_at desc`,
    );
    if (audits.length === 0) return [];
    const findings = await tx.query<{ id: string; audit_id: string; issue_code: string; url: string; detail: string; title: string | null }>(
      `select f.id, f.audit_id, f.issue_code, f.url, f.detail, p.data ->> 'title' as title
         from audit_findings f
         left join crawled_pages p on p.audit_id = f.audit_id and p.url = f.url
        where f.audit_id = any($1::uuid[]) and f.issue_code = any($2::text[]) and f.url is not null
        order by f.url limit 100`,
      [audits.map((a) => a.id), [...ARTICLE_ISSUES]],
    );
    const byId = new Map(audits.map((a) => [a.id, a]));
    return [
      ...audits.map((a) => ({
        kind: "audit_completed",
        key: a.domain,
        entityId: a.id,
        subject: a.domain,
        summary: `Site health ${a.health_score ?? "unknown"} of 100`,
        score: a.health_score,
        data: { auditId: a.id, domain: a.domain },
        at: new Date(a.completed_at),
      })),
      ...findings.map((f) => {
        const audit = byId.get(f.audit_id)!;
        // A starting topic and keyword from the page's own title. A person confirms them.
        const suggestion = suggestArticle({ url: f.url, title: f.title, domain: audit.domain });
        return {
          kind: "audit_finding",
          key: `${f.issue_code}:${f.url}`,
          entityId: f.audit_id,
          subject: f.url,
          summary: f.detail || f.issue_code,
          score: null,
          data: { auditId: f.audit_id, issueCode: f.issue_code, url: f.url, domain: audit.domain, ...suggestion },
          at: new Date(audit.completed_at),
        };
      }),
    ];
  },

  async createAndStart(orgId, { domain }) {
    const { db } = getDeps();
    const auditId = await db.withOrg(orgId, async (tx) => {
      await tx.query(`insert into sites (org_id, domain) values ($1, $2) on conflict (org_id, domain) do nothing`, [
        orgId,
        domain,
      ]);
      const [site] = await tx.query<{ id: string }>(`select id from sites where domain = $1`, [domain]);
      const [audit] = await tx.query<{ id: string }>(
        `insert into audits (org_id, site_id, max_pages) values ($1, $2, $3) returning id`,
        [orgId, site.id, env().MARKIE_AUDIT_MAX_PAGES],
      );
      return audit.id;
    });

    try {
      const wf = await start(seoAuditWorkflow, [orgId, auditId]);
      await db.withOrg(orgId, (tx) =>
        tx.query(`update audits set workflow_run_id = $2 where id = $1`, [auditId, wf.runId]),
      );
    } catch (err) {
      await db.withOrg(orgId, (tx) =>
        tx.query(`update audits set status = 'failed', error = 'could not start the audit' where id = $1`, [auditId]),
      );
      throw err;
    }
    return { id: auditId, statusPath: statusPath(auditId) };
  },
});
