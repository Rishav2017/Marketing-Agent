import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { TONES } from "@/src/linkedin/draft";
import { draftsToday, loadSource, markBatchFailed } from "@/src/linkedin/run";
import { linkedinPostsWorkflow } from "@/workflows/linkedin-posts";

export const LinkedInInput = z.object({
  count: z.coerce.number().int().min(1).max(5).default(3),
  tone: z.enum(TONES).default("thought_leader"),
  // What the posts should be about. Left out, the agent picks angles from the profile and articles.
  topic: z
    .string()
    .trim()
    .max(200)
    .transform((t) => t || undefined)
    .optional(),
});
export type LinkedInInput = z.infer<typeof LinkedInInput>;

/** Thrown when the organisation has not said what it sells. */
export class NoProductProfile extends Error {
  name = "NoProductProfile";
}

/** Thrown when the organisation has used its drafts for the day. */
export class DraftLimitReached extends Error {
  name = "DraftLimitReached";
}

const statusPath = (id: string) => `/linkedin?batch=${id}`;

export const linkedinPosts = defineCapability<LinkedInInput>({
  contractVersion: CONTRACT_VERSION,
  id: "linkedin-posts",
  title: "LinkedIn posts",
  summary: "Drafts LinkedIn posts from the organisation's product profile and published articles, for a person to edit, approve and post. Posts nothing.",
  inputSchema: LinkedInInput,
  requiredTools: ["model"],
  requiredScopes: [],
  entity: "linkedin_batches",
  statusPath,

  /** Every post that was not dismissed, with what it was written about. */
  async results(tx) {
    const posts = await tx.query<{ id: string; batch_id: string; angle: string; status: string; topic: string | null; created_at: Date }>(
      `select p.id, p.batch_id, p.angle, p.status, b.topic, p.created_at
         from linkedin_posts p join linkedin_batches b on b.id = p.batch_id
        where p.status <> 'dismissed' order by p.created_at desc limit 50`,
    );
    return posts.map((p) => ({
      kind: "linkedin_post",
      key: p.id,
      entityId: p.batch_id,
      subject: p.topic ?? "LinkedIn",
      summary: p.angle,
      score: null,
      data: { status: p.status, topic: p.topic },
      at: new Date(p.created_at),
    }));
  },

  async createAndStart(orgId, { count, tone, topic }) {
    const { db, linkedinDailyDrafts } = getDeps();
    const made = await db.withOrg(orgId, async (tx) => {
      const [running] = await tx.query<{ id: string }>(
        `select id from linkedin_batches where status in ('queued', 'drafting') order by created_at desc limit 1`,
      );
      if (running) return { id: running.id, fresh: false };
      if (!(await loadSource(tx))) throw new NoProductProfile("no product profile to write from");
      if ((await draftsToday(tx)) + count > linkedinDailyDrafts) throw new DraftLimitReached("daily LinkedIn drafts used up");
      const [batch] = await tx.query<{ id: string }>(
        `insert into linkedin_batches (org_id, tone, topic, wanted) values ($1, $2, $3, $4) returning id`,
        [orgId, tone, topic ?? null, count],
      );
      return { id: batch.id, fresh: true };
    });
    if (!made.fresh) return { id: made.id, statusPath: statusPath(made.id) };

    try {
      const wf = await start(linkedinPostsWorkflow, [orgId, made.id]);
      await db.withOrg(orgId, (tx) =>
        tx.query(`update linkedin_batches set workflow_run_id = $2 where id = $1`, [made.id, wf.runId]),
      );
    } catch (err) {
      await markBatchFailed({ db, orgId, batchId: made.id }, "could not start the drafts");
      throw err;
    }
    return { id: made.id, statusPath: statusPath(made.id) };
  },
});
