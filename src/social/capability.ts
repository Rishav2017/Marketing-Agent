import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps, type Deps } from "@/src/deps";
import { socialPostsWorkflow } from "@/workflows/social-posts";
import type { Channel } from "./channel";
import { draftsToday, loadSource, markBatchFailed } from "./run";

/** Thrown when the organisation has not said what it sells. */
export class NoProductProfile extends Error {
  name = "NoProductProfile";
}

/** Thrown when the organisation has used its drafts for the day. */
export class DraftLimitReached extends Error {
  name = "DraftLimitReached";
}

export const socialInput = (channel: Channel) =>
  z.object({
    count: z.coerce.number().int().min(1).max(5).default(3),
    tone: z.enum(channel.tones as [string, ...string[]]).default(channel.defaultTone),
    // What the posts should be about. Left out, the agent picks angles from the profile and articles.
    topic: z
      .string()
      .trim()
      .max(200)
      .transform((t) => t || undefined)
      .optional(),
    // A post already written for another network, to be reworded for this one. One draft comes back.
    adaptFrom: z
      .string()
      .trim()
      .max(5000)
      .transform((t) => t || undefined)
      .optional(),
  });
export type SocialInput = { count: number; tone: string; topic?: string; adaptFrom?: string };

/** The posts agent for one network: drafts for a person to edit, approve and post. It posts nothing itself. */
export function socialPostsCapability(opts: { channel: Channel; id: string; summary: string; path: string; dailyDrafts: (deps: Deps) => number }) {
  const { channel } = opts;
  const statusPath = (id: string) => `${opts.path}?batch=${id}`;
  return defineCapability<SocialInput>({
    contractVersion: CONTRACT_VERSION,
    id: opts.id,
    title: `${channel.name} posts`,
    summary: opts.summary,
    inputSchema: socialInput(channel) as unknown as z.ZodType<SocialInput>,
    requiredTools: ["model"],
    requiredScopes: [],
    entity: channel.batches,
    statusPath,

    /** Every post that was not dismissed, with what it was written about. */
    async results(tx) {
      const posts = await tx.query<{ id: string; batch_id: string; angle: string; status: string; topic: string | null; created_at: Date }>(
        `select p.id, p.batch_id, p.angle, p.status, b.topic, p.created_at
           from ${channel.posts} p join ${channel.batches} b on b.id = p.batch_id
          where p.status <> 'dismissed' order by p.created_at desc limit 50`,
      );
      return posts.map((p) => ({
        kind: `${channel.id}_post`,
        key: p.id,
        entityId: p.batch_id,
        subject: p.topic ?? channel.name,
        summary: p.angle,
        score: null,
        data: { status: p.status, topic: p.topic },
        at: new Date(p.created_at),
      }));
    },

    async createAndStart(orgId, { count, tone, topic, adaptFrom }) {
      const deps = getDeps();
      const { db } = deps;
      // A post to reword gives exactly one draft.
      const wanted = adaptFrom ? 1 : count;
      const made = await db.withOrg(orgId, async (tx) => {
        const [running] = await tx.query<{ id: string }>(
          `select id from ${channel.batches} where status in ('queued', 'drafting') order by created_at desc limit 1`,
        );
        if (running) return { id: running.id, fresh: false };
        if (!(await loadSource(tx))) throw new NoProductProfile("no product profile to write from");
        if ((await draftsToday(tx, channel)) + wanted > opts.dailyDrafts(deps)) throw new DraftLimitReached(`daily ${channel.name} drafts used up`);
        const [batch] = await tx.query<{ id: string }>(
          `insert into ${channel.batches} (org_id, tone, topic, wanted, adapt_from) values ($1, $2, $3, $4, $5) returning id`,
          [orgId, tone, topic ?? null, wanted, adaptFrom ?? null],
        );
        return { id: batch.id, fresh: true };
      });
      if (!made.fresh) return { id: made.id, statusPath: statusPath(made.id) };

      try {
        const wf = await start(socialPostsWorkflow, [channel.id, orgId, made.id]);
        await db.withOrg(orgId, (tx) => tx.query(`update ${channel.batches} set workflow_run_id = $2 where id = $1`, [made.id, wf.runId]));
      } catch (err) {
        await markBatchFailed({ db, orgId, batchId: made.id, channel }, "could not start the drafts");
        throw err;
      }
      return { id: made.id, statusPath: statusPath(made.id) };
    },
  });
}
