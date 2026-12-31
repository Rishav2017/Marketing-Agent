import type { Tx } from "./db/client";
import type { NodeUsage } from "./schemas";

export type Prices = { inputPerMTok: number; outputPerMTok: number };
export type Limits = { maxModelSteps: number; maxCostUsd: number; researchMaxSteps: number };
export type Spent = { modelSteps: number; costUsd: number };

export function costUsd(usage: Pick<NodeUsage, "inputTokens" | "outputTokens">, prices: Prices) {
  return (
    (usage.inputTokens * prices.inputPerMTok + usage.outputTokens * prices.outputPerMTok) / 1e6
  );
}

/**
 * What the ledger and the budget are kept for: an article run, or another agent's
 * own row. `table` is where the status lives, `ledgerColumn` is its column in node_runs.
 * A fixed list, never built from input, because both names go into SQL.
 */
export type Subject =
  | { table: "runs"; ledgerColumn: "run_id" }
  | { table: "reddit_scans"; ledgerColumn: "scan_id" }
  | { table: "linkedin_batches"; ledgerColumn: "linkedin_batch_id" }
  | { table: "facebook_batches"; ledgerColumn: "facebook_batch_id" }
  | { table: "ad_plans"; ledgerColumn: "ad_plan_id" }
  | { table: "x_batches"; ledgerColumn: "x_batch_id" };
export const RUN_SUBJECT: Subject = { table: "runs", ledgerColumn: "run_id" };
export const REDDIT_SCAN_SUBJECT: Subject = { table: "reddit_scans", ledgerColumn: "scan_id" };
export const LINKEDIN_SUBJECT: Subject = { table: "linkedin_batches", ledgerColumn: "linkedin_batch_id" };
export const AD_PLAN_SUBJECT: Subject = { table: "ad_plans", ledgerColumn: "ad_plan_id" };
export const FACEBOOK_SUBJECT: Subject = { table: "facebook_batches", ledgerColumn: "facebook_batch_id" };
export const X_SUBJECT: Subject = { table: "x_batches", ledgerColumn: "x_batch_id" };

export async function spentSoFar(tx: Tx, runId: string, subject: Subject = RUN_SUBJECT): Promise<Spent> {
  const [row] = await tx.query<{ steps: number; cost: number }>(
    `select coalesce(sum(model_steps), 0)::int as steps,
            coalesce(sum(cost_usd), 0)::float8 as cost
       from node_runs where ${subject.ledgerColumn} = $1`,
    [runId],
  );
  return { modelSteps: row.steps, costUsd: row.cost };
}

export function remaining(limits: Limits, spent: Spent) {
  return {
    modelSteps: limits.maxModelSteps - spent.modelSteps,
    costUsd: limits.maxCostUsd - spent.costUsd,
  };
}

export function isExhausted(limits: Limits, spent: Spent) {
  const left = remaining(limits, spent);
  return left.modelSteps <= 0 || left.costUsd <= 0;
}

/**
 * Thrown by a node to stop the whole run on purpose (budget hit, research
 * could not finish). Carries the usage already incurred so it is still charged.
 */
export class NodeHalt extends Error {
  constructor(
    public reason: string,
    public usage: NodeUsage,
    /** A sentence for the person reading the run page. */
    public detail?: string,
  ) {
    super(`run halted: ${reason}${detail ? ` (${detail})` : ""}`);
  }
}
