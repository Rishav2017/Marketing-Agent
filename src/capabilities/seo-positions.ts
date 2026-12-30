import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { listKeywords, markCheckFailed } from "@/src/seo/positions";
import { seoPositionsWorkflow } from "@/workflows/seo-positions";

/** A check takes no input: it looks up every keyword the organisation tracks. */
export const PositionsInput = z.object({});
export type PositionsInput = z.infer<typeof PositionsInput>;

/** Thrown when there is nothing to check. */
export class NoTrackedKeywords extends Error {
  name = "NoTrackedKeywords";
}

const statusPath = (id: string) => `/seo/positions?check=${id}`;

export const seoPositions = defineCapability<PositionsInput>({
  contractVersion: CONTRACT_VERSION,
  id: "seo-positions",
  title: "Position tracking",
  summary: "Looks up the organisation's tracked keywords on Google and records where its domain stands. Uses no model.",
  inputSchema: PositionsInput,
  requiredTools: ["seoData"],
  requiredScopes: [],
  entity: "position_checks",
  statusPath,

  /** Where each tracked keyword stands, and when positions were last checked. Keywords are typed by the organisation. */
  async results(tx) {
    const [check] = await tx.query<{ id: string; completed_at: Date }>(
      `select id, completed_at from position_checks where status = 'completed' order by completed_at desc limit 1`,
    );
    if (!check) return [];
    const keywords = (await listKeywords(tx)).filter((k) => k.checkedAt);
    return [
      {
        kind: "position_check",
        key: "latest",
        entityId: check.id,
        subject: "Tracked keywords",
        summary: `${keywords.length} keywords checked`,
        score: null,
        data: { checkId: check.id },
        at: new Date(check.completed_at),
      },
      ...keywords.map((k) => ({
        kind: "keyword_position",
        key: `${k.domain}:${k.keyword}`,
        entityId: check.id,
        subject: k.keyword,
        summary: k.position ? `${k.domain} is at position ${k.position}` : `${k.domain} is not in the top 100`,
        score: k.position ?? null,
        data: { domain: k.domain, keyword: k.keyword, position: k.position ?? null, previous: k.previous ?? null, url: k.url },
        at: k.checkedAt!,
      })),
    ];
  },

  async createAndStart(orgId) {
    const { db } = getDeps();
    const made = await db.withOrg(orgId, async (tx) => {
      const [running] = await tx.query<{ id: string }>(
        `select id from position_checks where status in ('queued', 'checking') order by created_at desc limit 1`,
      );
      if (running) return { id: running.id, fresh: false };
      const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from tracked_keywords`);
      if (n === 0) throw new NoTrackedKeywords("no keywords to check");
      const [check] = await tx.query<{ id: string }>(`insert into position_checks (org_id) values ($1) returning id`, [orgId]);
      return { id: check.id, fresh: true };
    });
    if (!made.fresh) return { id: made.id, statusPath: statusPath(made.id) };

    try {
      const wf = await start(seoPositionsWorkflow, [orgId, made.id]);
      await db.withOrg(orgId, (tx) =>
        tx.query(`update position_checks set workflow_run_id = $2 where id = $1`, [made.id, wf.runId]),
      );
    } catch (err) {
      await markCheckFailed({ db, orgId, checkId: made.id }, "could not start the check");
      throw err;
    }
    return { id: made.id, statusPath: statusPath(made.id) };
  },
});
