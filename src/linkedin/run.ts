import type { LanguageModel } from "ai";
import { BRAND_VOICE } from "../brand-voice";
import { LINKEDIN_SUBJECT, type Limits, type Prices } from "../budget";
import type { Db, Tx } from "../db/client";
import { loadProfile } from "../reddit/profile";
import { runNode } from "../run-node";
import { checkPost } from "./checks";
import { isTone, MAX_POST_CHARS, writePost, type PostSource, type Tone } from "./draft";

/** A post can be rewritten by the model this many times. Each rewrite is a paid call. */
export const MAX_REWRITES = 5;
const MAX_ARTICLES = 8;

/** What a person can set. */
export const POST_STATUSES = ["draft", "approved", "posted", "dismissed"] as const;
export type PostStatus = (typeof POST_STATUSES)[number];
/** Set only by posting through LinkedIn: on its way, and "LinkedIn never answered". */
export type AnyPostStatus = PostStatus | "posting" | "unconfirmed";
/** A claim older than this was interrupted: a person may settle it. */
export const STALE_POSTING_MINUTES = 2;
export const isPostStatus = (v: unknown): v is PostStatus => (POST_STATUSES as readonly unknown[]).includes(v);

type Ctx = { db: Db; model: LanguageModel; limits: Limits; prices: Prices; orgId: string; batchId: string };

/** What the agent may write from: the product profile and the organisation's own published articles. Null without a profile. */
export async function loadSource(tx: Tx): Promise<PostSource | null> {
  const profile = await loadProfile(tx);
  if (!profile) return null;
  const articles = await tx.query<{ topic: string; keyword: string }>(
    `select topic, keyword from runs where status = 'published' order by created_at desc limit $1`,
    [MAX_ARTICLES],
  );
  return {
    product: { name: profile.productName, description: profile.description, audience: profile.audience },
    articles,
    voice: BRAND_VOICE,
  };
}

/** Drafts this organisation asked for in the past 24 hours. */
export async function draftsToday(tx: Tx): Promise<number> {
  const [row] = await tx.query<{ n: number }>(
    `select coalesce(sum(wanted), 0)::int as n from linkedin_batches where created_at > now() - interval '24 hours' and status <> 'failed'`,
  );
  return row.n;
}

export async function beginBatch({ db, orgId, batchId }: Ctx): Promise<number> {
  const [batch] = await db.withOrg(orgId, (tx) =>
    tx.query<{ wanted: number }>(`update linkedin_batches set status = 'drafting', updated_at = now() where id = $1 returning wanted`, [batchId]),
  );
  if (!batch) throw new Error(`linkedin batch ${batchId} not found`);
  return batch.wanted;
}

/**
 * Writes the post at one position of the batch: one model call, through the budget
 * gate and the ledger. "ok" after a draft, "failed" when this one could not be
 * written, or the reason the budget gate stopped the batch.
 */
export async function draftNext(ctx: Ctx, position: number): Promise<"ok" | "failed" | string> {
  const { db, orgId, batchId } = ctx;
  const ready = await db.withOrg(orgId, async (tx) => {
    const [batch] = await tx.query<{ tone: string; topic: string | null }>(`select tone, topic from linkedin_batches where id = $1`, [batchId]);
    const done = await tx.query<{ position: number; angle: string }>(`select position, angle from linkedin_posts where batch_id = $1`, [batchId]);
    const source = await loadSource(tx);
    if (!source) throw new Error("The product profile was removed while the posts were being written.");
    return { batch, done, source };
  });
  if (ready.done.some((p) => p.position === position)) return "ok"; // a step that runs twice
  const tone: Tone = isTone(ready.batch.tone) ? ready.batch.tone : "thought_leader";

  try {
    const outcome = await runNode(
      { db, orgId, runId: batchId, subject: LINKEDIN_SUBJECT, prices: ctx.prices, limits: ctx.limits },
      { name: "linkedin-draft", runStatus: "drafting" },
      async () => {
        const { draft, usage } = await writePost(
          ready.source,
          { task: "draft", tone, topic: ready.batch.topic, avoid: ready.done.map((p) => p.angle) },
          ctx,
        );
        await db.withOrg(orgId, (tx) =>
          tx.query(
            `insert into linkedin_posts (org_id, batch_id, position, tone, angle, body, original_body, checks)
             values ($1, $2, $3, $4, $5, $6, $6, $7::text::jsonb)
             on conflict (batch_id, position) do nothing`,
            [orgId, batchId, position, tone, draft.angle, draft.body, JSON.stringify(checkPost(draft.body, ready.source))],
          ),
        );
        return { artifact: null, usage };
      },
    );
    return outcome.halted ?? "ok";
  } catch {
    // An answer that is not in shape, or a model error: this position stays empty and the batch goes on.
    return "failed";
  }
}

/** Closes the batch. It fails only when not one post was written. */
export async function finishBatch({ db, orgId, batchId }: Ctx, stoppedEarly: string | null): Promise<{ written: number }> {
  return db.withOrg(orgId, async (tx) => {
    const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from linkedin_posts where batch_id = $1`, [batchId]);
    if (n === 0) throw new Error(stoppedEarly === "budget_exceeded" ? "The budget ran out before a post was written." : "No post could be written. Try again later.");
    await tx.query(
      `update linkedin_batches set status = 'completed', stopped_early = $2, completed_at = now(), updated_at = now() where id = $1`,
      [batchId, stoppedEarly],
    );
    return { written: n };
  });
}

export async function markBatchFailed({ db, orgId, batchId }: Pick<Ctx, "db" | "orgId" | "batchId">, error: string) {
  await db.withOrg(orgId, (tx) =>
    tx.query(`update linkedin_batches set status = 'failed', error = $2, updated_at = now() where id = $1`, [batchId, error]),
  );
}

export type RewriteOutcome = "ok" | "not-found" | "limit" | "budget" | "failed";

/** Rewrites one post in a tone: one more model call, charged to the post's batch. Only a draft can be rewritten. */
export async function rewritePost(ctx: Omit<Ctx, "batchId">, postId: string, tone: Tone): Promise<RewriteOutcome> {
  const { db, orgId } = ctx;
  const found = await db.withOrg(orgId, async (tx) => {
    const [post] = await tx.query<{ batch_id: string; body: string; rewrites: number; batch_status: string }>(
      `select p.batch_id, p.body, p.rewrites, b.status as batch_status
         from linkedin_posts p join linkedin_batches b on b.id = p.batch_id
        where p.id = $1 and p.status = 'draft'`,
      [postId],
    );
    return post ? { post, source: await loadSource(tx) } : null;
  });
  if (!found?.source) return "not-found";
  if (found.post.rewrites >= MAX_REWRITES) return "limit";
  const { post, source } = found;

  try {
    const outcome = await runNode(
      { db, orgId, runId: post.batch_id, subject: LINKEDIN_SUBJECT, prices: ctx.prices, limits: ctx.limits },
      // A rewrite leaves the batch's own status as it was.
      { name: "linkedin-rewrite", runStatus: post.batch_status },
      async () => {
        const { draft, usage } = await writePost(source, { task: "rewrite", tone, current: post.body }, ctx);
        await db.withOrg(orgId, (tx) =>
          tx.query(
            // The rewrite is now "what the agent wrote": later edits are compared with it.
            `update linkedin_posts set body = $2, original_body = $2, tone = $3, checks = $4::text::jsonb, rewrites = rewrites + 1, edited = false, updated_at = now()
              where id = $1 and status = 'draft'`,
            [postId, draft.body, tone, JSON.stringify(checkPost(draft.body, source))],
          ),
        );
        return { artifact: null, usage };
      },
    );
    return outcome.halted ? "budget" : "ok";
  } catch {
    return "failed";
  }
}

/** A person's own wording replaces the draft's. Checked again, because an edit can add a figure. */
export async function saveEdit(tx: Tx, postId: string, body: string): Promise<"ok" | "not-found" | "invalid"> {
  const text = body.replace(/\r\n/g, "\n").trim();
  if (text.length < 1 || text.length > MAX_POST_CHARS) return "invalid";
  const source = await loadSource(tx);
  // Changing an approved post takes the approval back: what is posted is what was approved.
  const rows = await tx.query<{ id: string }>(
    `update linkedin_posts
        set status = case when status = 'approved' and body <> $2 then 'draft' else status end,
            body = $2, checks = $3::text::jsonb, edited = (original_body <> $2), updated_at = now()
      where id = $1 and status in ('draft', 'approved') returning id`,
    [postId, text, JSON.stringify(source ? checkPost(text, source) : [])],
  );
  return rows.length ? "ok" : "not-found";
}

/** A link to a post on LinkedIn, or null if it is anything else. */
export function linkedInPostUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 500 || !URL.canParse(value)) return null;
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !(host === "linkedin.com" || host.endsWith(".linkedin.com"))) return null;
  return `https://${host}${url.pathname}`;
}

/**
 * Records what a person decided. Nothing is posted from here: "posted" means they
 * posted it on LinkedIn themselves, and may keep the link to it.
 */
export async function setPostStatus(tx: Tx, postId: string, status: PostStatus, by: string, link = ""): Promise<"ok" | "not-found" | "post-link"> {
  let url: string | null = null;
  if (status === "posted" && link.trim()) {
    url = linkedInPostUrl(link);
    if (!url) return "post-link";
  }
  // The statuses a post may be in to move to each one. Only an approved post can be marked posted.
  // "unconfirmed" (and a claim that was interrupted) is settled by a person: it was posted, or it was not.
  const from: Record<PostStatus, AnyPostStatus[]> = {
    draft: ["approved", "dismissed"],
    approved: ["draft", "posted", "unconfirmed", "posting"],
    posted: ["approved", "unconfirmed", "posting"],
    dismissed: ["draft", "approved"],
  };
  const rows = await tx.query<{ id: string }>(
    `update linkedin_posts
        set status = $2, post_url = $3, decided_by = $4, decided_at = now(), updated_at = now(),
            posted_via = case when $2 = 'posted' then coalesce(posted_via, case when status in ('unconfirmed', 'posting') then 'api' else 'manual' end) end,
            linkedin_urn = case when $2 = 'posted' then linkedin_urn end,
            publish_error = null
      where id = $1 and status = any($5::text[])
        and (status <> 'posting' or publish_started_at < now() - make_interval(mins => $6))
      returning id`,
    [postId, status, status === "posted" ? url : null, by, from[status], STALE_POSTING_MINUTES],
  );
  return rows.length ? "ok" : "not-found";
}

export type PostRow = {
  id: string;
  batch_id: string;
  tone: string;
  angle: string;
  body: string;
  checks: string[];
  status: AnyPostStatus;
  rewrites: number;
  edited: boolean;
  post_url: string | null;
  created_at: Date;
  decided_at: Date | null;
  posted_via: "manual" | "api" | "practice" | null;
  publish_error: string | null;
  publish_started_at: Date | null;
};
export const POST_COLUMNS = `id, batch_id, tone, angle, body, checks, status, rewrites, edited, post_url, created_at, decided_at, posted_via, publish_error, publish_started_at`;
