import type { Tx } from "../db/client";
import { RunReport } from "../schemas";

/** Final node: write the run report and the terminal status. */
export async function trackRun(
  tx: Tx,
  args: { orgId: string; runId: string; outcome: RunReport["outcome"]; reason?: string },
): Promise<RunReport> {
  const nodes = await tx.query<{
    node: string;
    status: string;
    duration_ms: number;
    model_steps: number;
    cost: number;
  }>(
    `select node, status, duration_ms, model_steps, cost_usd::float8 as cost
       from node_runs where run_id = $1 order by created_at`,
    [args.runId],
  );
  const [checks] = await tx.query<{ content: { passed: boolean } }>(
    `select content from run_artifacts where run_id = $1 and kind = 'checks'`,
    [args.runId],
  );
  const [publication] = await tx.query<{ url: string }>(
    `select url from publications where run_id = $1`,
    [args.runId],
  );

  const report = RunReport.parse({
    outcome: args.outcome,
    reason: args.reason,
    url: publication?.url,
    checksPassed: checks?.content.passed,
    modelSteps: nodes.reduce((n, r) => n + r.model_steps, 0),
    costUsd: nodes.reduce((n, r) => n + r.cost, 0),
    nodes: nodes.map((n) => ({ node: n.node, status: n.status, durationMs: n.duration_ms })),
  });

  await tx.query(
    `insert into run_artifacts (org_id, run_id, kind, content) values ($1, $2, 'report', $3::text::jsonb)
     on conflict (run_id, kind) do update set content = excluded.content`,
    [args.orgId, args.runId, JSON.stringify(report)],
  );
  await tx.query(
    `update runs set status = $2, halt_reason = $3, updated_at = now() where id = $1`,
    [args.runId, args.outcome, args.reason ?? null],
  );
  return report;
}
