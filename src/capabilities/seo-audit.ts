import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { env } from "@/src/env";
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
