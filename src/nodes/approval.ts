import type { Tx } from "../db/client";
import type { ApprovalDecision } from "../schemas";

/** Token of the durable hook the workflow waits on for this run. Not a secret. */
export const approvalToken = (runId: string) => `approval:${runId}`;

/** Record that a human decision is needed. Safe to repeat. */
export async function requestApproval(tx: Tx, args: { orgId: string; runId: string }) {
  await tx.query(
    `insert into approvals (org_id, run_id, hook_token) values ($1, $2, $3)
     on conflict (run_id) do nothing`,
    [args.orgId, args.runId, approvalToken(args.runId)],
  );
  await tx.query(`update runs set status = 'awaiting_approval', updated_at = now() where id = $1`, [
    args.runId,
  ]);
}

/**
 * Apply a human decision. The first decision wins: a second one (double
 * click, replayed step) changes nothing and gets the stored outcome back.
 */
export async function recordDecision(
  tx: Tx,
  runId: string,
  decision: ApprovalDecision,
): Promise<"approved" | "rejected"> {
  const status = decision.approved ? "approved" : "rejected";
  const updated = await tx.query<{ status: "approved" | "rejected" }>(
    `update approvals set status = $2, decided_by = $3, comment = $4, decided_at = now()
      where run_id = $1 and status = 'pending' returning status`,
    [runId, status, decision.decidedBy, decision.comment],
  );
  if (updated.length) return updated[0].status;
  const [existing] = await tx.query<{ status: "approved" | "rejected" }>(
    `select status from approvals where run_id = $1`,
    [runId],
  );
  if (!existing) throw new Error(`no approval request for run ${runId}`);
  return existing.status;
}
