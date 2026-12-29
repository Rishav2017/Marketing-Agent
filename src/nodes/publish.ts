import type { Db, Tx } from "../db/client";
import { PublishPayload, PublishResult, type Draft } from "../schemas";
import type { Cms } from "../tools/cms";

/** One publish per run, so the key is the run. */
export const publishKey = (runId: string) => `cms.publish:${runId}`;

/**
 * Outbox, part 1: record the intent to publish. The unique
 * (org_id, idempotency_key) constraint makes a repeat return the same row.
 */
export async function enqueuePublish(
  tx: Tx,
  args: { orgId: string; runId: string; draft: Draft },
): Promise<{ outboxId: string }> {
  const payload = PublishPayload.parse(args.draft);
  const key = publishKey(args.runId);
  await tx.query(
    `insert into outbox (org_id, run_id, kind, idempotency_key, payload)
     values ($1, $2, 'cms.publish', $3, $4::text::jsonb)
     on conflict (org_id, idempotency_key) do nothing`,
    [args.orgId, args.runId, key, JSON.stringify(payload)],
  );
  const [row] = await tx.query<{ id: string }>(
    `select id from outbox where idempotency_key = $1`,
    [key],
  );
  await tx.query(`update runs set status = 'publishing', updated_at = now() where id = $1`, [
    args.runId,
  ]);
  return { outboxId: row.id };
}

/**
 * Outbox, part 2: deliver. The row lock makes concurrent dispatches take
 * turns, and the second one finds status = 'sent' and returns the stored
 * result without calling the CMS. If we crash after the CMS call but before
 * commit, the retry calls the CMS again with the same idempotency key, which
 * the CMS must answer with the original post.
 */
export async function dispatchPublish(
  db: Db,
  args: { orgId: string; outboxId: string },
  cms: Cms,
): Promise<PublishResult> {
  return db.withOrg(args.orgId, async (tx) => {
    const [row] = await tx.query<{
      run_id: string;
      status: string;
      idempotency_key: string;
      payload: unknown;
      result: unknown;
    }>(
      `select run_id, status, idempotency_key, payload, result from outbox where id = $1 for update`,
      [args.outboxId],
    );
    if (!row) throw new Error(`outbox row ${args.outboxId} not found`);
    if (row.status === "sent") return PublishResult.parse(row.result);

    const result = await cms.publish(PublishPayload.parse(row.payload), {
      idempotencyKey: row.idempotency_key,
    });

    await tx.query(
      `update outbox set status = 'sent', attempts = attempts + 1, result = $2::text::jsonb, sent_at = now()
        where id = $1`,
      [args.outboxId, JSON.stringify(result)],
    );
    await tx.query(
      `insert into publications (org_id, run_id, outbox_id, external_id, url)
       values ($1, $2, $3, $4, $5) on conflict (outbox_id) do nothing`,
      [args.orgId, row.run_id, args.outboxId, result.externalId, result.url],
    );
    return result;
  });
}
