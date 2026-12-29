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
