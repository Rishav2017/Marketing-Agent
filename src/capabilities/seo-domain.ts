import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { lookupsToday, markReportFailed, reusableReport } from "@/src/seo/domain";
import { seoDomainWorkflow } from "@/workflows/seo-domain";
import { toDomain } from "./seo-audit";

/** Accepts a URL or a bare domain: the organisation's own site or anyone else's. */
export const DomainInput = z.object({
  domain: z.string().transform(toDomain).pipe(z.string()),
});
export type DomainInput = z.infer<typeof DomainInput>;

/** Thrown when the organisation has used its paid lookups for the day. */
export class LookupLimitReached extends Error {
  name = "LookupLimitReached";
}

const statusPath = (id: string) => `/seo/domain?report=${id}`;

export const seoDomain = defineCapability<DomainInput>({
  contractVersion: CONTRACT_VERSION,
  id: "seo-domain",
  title: "Domain analysis",
  summary: "Looks up what a domain ranks for on Google: estimated traffic, keywords and top pages. Uses no model.",
  inputSchema: DomainInput,
  requiredTools: ["seoData"],
  requiredScopes: [],
  entity: "domain_reports",
  statusPath,

  async createAndStart(orgId, { domain }) {
    const { db, seoDailyLookups } = getDeps();
    const made = await db.withOrg(orgId, async (tx) => {
      // A recent report, or one on its way, is shown instead of paying for the same data twice.
      const existing = await reusableReport(tx, domain);
      if (existing) return { id: existing, fresh: false };
      if ((await lookupsToday(tx)) >= seoDailyLookups) throw new LookupLimitReached("daily domain lookups used up");
      const [report] = await tx.query<{ id: string }>(
        `insert into domain_reports (org_id, domain) values ($1, $2) returning id`,
        [orgId, domain],
      );
      return { id: report.id, fresh: true };
    });
    if (!made.fresh) return { id: made.id, statusPath: statusPath(made.id) };

    try {
      const wf = await start(seoDomainWorkflow, [orgId, made.id]);
      await db.withOrg(orgId, (tx) =>
        tx.query(`update domain_reports set workflow_run_id = $2 where id = $1`, [made.id, wf.runId]),
      );
    } catch (err) {
      await markReportFailed({ db, orgId, reportId: made.id }, "could not start the lookup");
      throw err;
    }
    return { id: made.id, statusPath: statusPath(made.id) };
  },
});
