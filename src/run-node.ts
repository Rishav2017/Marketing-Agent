import {
  costUsd,
  isExhausted,
  NodeHalt,
  remaining,
  spentSoFar,
  type Limits,
  type Prices,
} from "./budget";
import type { Db } from "./db/client";
import type { NodeUsage } from "./schemas";
import { traceNode } from "./telemetry";

export type NodeOutcome = { halted?: string };

type Ctx = { db: Db; limits: Limits; prices: Prices; orgId: string; runId: string };

/**
 * Wraps every model-using node: budget gate before, trace span around,
 * ledger row + artifact after. Returns { halted } instead of throwing when
 * the run should stop on purpose, so the workflow can branch on it.
 */
export async function runNode(
  ctx: Ctx,
  node: { name: string; runStatus: string; artifactKind: string },
  fn: (left: { modelSteps: number; costUsd: number }) => Promise<{ artifact: unknown; usage: NodeUsage }>,
): Promise<NodeOutcome> {
  const { db, orgId, runId } = ctx;
  const started = Date.now();

  const record = (status: string, usage: NodeUsage, error?: string) =>
    db.withOrg(orgId, (tx) =>
      tx.query(
        `insert into node_runs
           (org_id, run_id, node, status, model_steps, input_tokens, output_tokens, cost_usd, duration_ms, error)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          orgId,
          runId,
          node.name,
          status,
          usage.modelSteps,
          usage.inputTokens,
          usage.outputTokens,
          costUsd(usage, ctx.prices),
          Date.now() - started,
          error ?? null,
        ],
      ),
    );

  return traceNode(node.name, { "markie.run_id": runId, "markie.org_id": orgId }, async (setAttrs) => {
    const spent = await db.withOrg(orgId, async (tx) => {
      await tx.query(`update runs set status = $2, updated_at = now() where id = $1`, [
        runId,
        node.runStatus,
      ]);
      return spentSoFar(tx, runId);
    });

    if (isExhausted(ctx.limits, spent)) {
      await record("halted", { modelSteps: 0, inputTokens: 0, outputTokens: 0 }, "budget_exceeded");
      setAttrs({ "markie.halted": "budget_exceeded" });
      return { halted: "budget_exceeded" };
    }

    try {
      const { artifact, usage } = await fn(remaining(ctx.limits, spent));
      await db.withOrg(orgId, (tx) =>
        tx.query(
          `insert into run_artifacts (org_id, run_id, kind, content) values ($1, $2, $3, $4::text::jsonb)
           on conflict (run_id, kind) do update set content = excluded.content`,
          [orgId, runId, node.artifactKind, JSON.stringify(artifact)],
        ),
      );
      await record("ok", usage);
      setAttrs({
        "markie.model_steps": usage.modelSteps,
        "markie.input_tokens": usage.inputTokens,
        "markie.output_tokens": usage.outputTokens,
      });
      return {};
    } catch (err) {
      if (err instanceof NodeHalt) {
        await record("halted", err.usage, err.detail ? `${err.reason}: ${err.detail}` : err.reason);
        setAttrs({ "markie.halted": err.reason });
        return { halted: err.reason };
      }
      await record("error", { modelSteps: 0, inputTokens: 0, outputTokens: 0 }, (err as Error).message);
      throw err;
    }
  });
}

export async function loadArtifact<T>(db: Db, orgId: string, runId: string, kind: string): Promise<T> {
  const [row] = await db.withOrg(orgId, (tx) =>
    tx.query<{ content: T }>(`select content from run_artifacts where run_id = $1 and kind = $2`, [
      runId,
      kind,
    ]),
  );
  if (!row) throw new Error(`run ${runId} has no ${kind} artifact`);
  return row.content;
}
