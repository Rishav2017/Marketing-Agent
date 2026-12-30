import type { Tx } from "../db/client";
import * as social from "../social/run";
import { LINKEDIN } from "./channel";

/**
 * The LinkedIn agent's drafting and review. All of it is the shared posts core
 * (src/social), run for LinkedIn.
 */
export { loadSource, MAX_REWRITES, POST_COLUMNS, POST_STATUSES, STALE_POSTING_MINUTES, isPostStatus } from "../social/run";
export type { AnyPostStatus, PostRow, PostStatus, RewriteOutcome } from "../social/run";

type Ctx = Omit<social.Ctx, "channel">;
const on = <T extends object>(ctx: T) => ({ ...ctx, channel: LINKEDIN });

export const draftsToday = (tx: Tx) => social.draftsToday(tx, LINKEDIN);
export const beginBatch = (ctx: Ctx) => social.beginBatch(on(ctx));
export const draftNext = (ctx: Ctx, position: number) => social.draftNext(on(ctx), position);
export const finishBatch = (ctx: Ctx, stoppedEarly: string | null) => social.finishBatch(on(ctx), stoppedEarly);
export const markBatchFailed = (ctx: Pick<Ctx, "db" | "orgId" | "batchId">, error: string) => social.markBatchFailed(on(ctx), error);
export const rewritePost = (ctx: Omit<Ctx, "batchId">, postId: string, tone: string) => social.rewritePost(on(ctx), postId, tone);
export const saveEdit = (tx: Tx, postId: string, body: string) => social.saveEdit(tx, LINKEDIN, postId, body);
export const linkedInPostUrl = (raw: string) => social.postLinkUrl(LINKEDIN, raw);
export const setPostStatus = (tx: Tx, postId: string, status: social.PostStatus, by: string, link = "") => social.setPostStatus(tx, LINKEDIN, postId, status, by, link);
