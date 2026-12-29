import { start } from "workflow/api";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { RunInput } from "@/src/schemas";
import { seoArticleWorkflow } from "@/workflows/seo-article";

const statusPath = (id: string) => `/runs/${id}`;

export const seoArticle = defineCapability<RunInput>({
  contractVersion: CONTRACT_VERSION,
  id: "seo-article",
  title: "SEO article",
  summary:
    "Researches a keyword, writes a grounded article, checks every claim, and publishes after a person approves.",
  inputSchema: RunInput,
  requiredTools: ["model", "researchTools", "cms"],
  requiredScopes: [],
  entity: "runs",
  statusPath,

  /** Every recent article run and how far it got. `data.status` says whether it was published. */
  async results(tx) {
    const runs = await tx.query<{
      id: string;
      topic: string;
      keyword: string;
      status: string;
      source: { kind?: string; issueCode?: string; url?: string } | null;
      updated_at: Date;
    }>(`select id, topic, keyword, status, source, updated_at from runs order by created_at desc limit 200`);
    return runs.map((r) => ({
      kind: "article",
      key: r.id,
      entityId: r.id,
      subject: r.keyword,
      summary: r.topic,
      score: null,
      data: {
        runId: r.id,
        status: r.status,
        topic: r.topic,
        keyword: r.keyword,
        sourceKind: r.source?.kind ?? null,
        sourceIssue: r.source?.issueCode ?? null,
        sourceUrl: r.source?.url ?? null,
      },
      at: new Date(r.updated_at),
    }));
  },

  async createAndStart(orgId, input) {
    const { db } = getDeps();
    const [run] = await db.withOrg(orgId, (tx) =>
      tx.query<{ id: string }>(
        `insert into runs (org_id, topic, keyword, competitors, source)
         values ($1, $2, $3, $4::text::jsonb, $5::text::jsonb) returning id`,
        [
          orgId,
          input.topic,
          input.keyword,
          JSON.stringify(input.competitors),
          input.source ? JSON.stringify(input.source) : null,
        ],
      ),
    );

    try {
      const wf = await start(seoArticleWorkflow, [orgId, run.id]);
      await db.withOrg(orgId, (tx) =>
        tx.query(`update runs set workflow_run_id = $2 where id = $1`, [run.id, wf.runId]),
      );
    } catch (err) {
      await db.withOrg(orgId, (tx) =>
        tx.query(`update runs set status = 'failed', halt_reason = 'could not start workflow' where id = $1`, [run.id]),
      );
      throw err;
    }
    return { id: run.id, statusPath: statusPath(run.id) };
  },
});
