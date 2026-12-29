// Scaffolds a new agent (capability) that conforms to docs/AGENT_STANDARD.md.
// Usage: pnpm new:agent <kebab-name>      e.g. pnpm new:agent social-post
//
// Writes three files and changes nothing else:
//   src/capabilities/<name>.ts   the capability (contract + createAndStart)
//   workflows/<name>.ts          a durable workflow with the harness patterns wired
//   tests/<name>.test.ts         the conformance test for this capability
// It never overwrites a file. Registering the capability is a deliberate manual step.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const name = process.argv[2];

if (!name || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) {
  console.error("Usage: pnpm new:agent <kebab-name>   e.g. pnpm new:agent social-post");
  process.exit(1);
}

const camel = name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
const pascal = camel[0].toUpperCase() + camel.slice(1);
const title = name[0].toUpperCase() + name.slice(1).replaceAll("-", " ");

const files = {
  [`src/capabilities/${name}.ts`]: `import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { ${camel}Workflow } from "@/workflows/${name}";

// TODO: the real input of this agent. Everything a caller sends is validated here first.
export const ${pascal}Input = z.object({
  topic: z.string().min(3).max(200),
});
export type ${pascal}Input = z.infer<typeof ${pascal}Input>;

const statusPath = (id: string) => \`/runs/\${id}\`;

export const ${camel} = defineCapability<${pascal}Input>({
  contractVersion: CONTRACT_VERSION,
  id: "${name}",
  title: "${title}",
  summary: "TODO: one sentence on what this agent does and what it produces.",
  inputSchema: ${pascal}Input,
  // TODO: list every Deps tool the workflow uses, and only those.
  requiredTools: ["model"],
  requiredScopes: [],
  // TODO: this starter borrows the article pipeline's \`runs\` table so that runNode, the
  // ledger and approvals work on day one. \`runs\` has no column saying which agent owns a
  // row, so before this agent ships give it its own table (migration with org_id + RLS,
  // then add the table to ENTITIES in src/capability.ts) and its own status page.
  entity: "runs",
  statusPath,

  async createAndStart(orgId, input) {
    const { db } = getDeps();
    // Always inside db.withOrg: the row is created under the caller's RLS.
    const [run] = await db.withOrg(orgId, (tx) =>
      tx.query<{ id: string }>(\`insert into runs (org_id, topic, keyword) values ($1, $2, $3) returning id\`, [
        orgId,
        input.topic,
        "${name}",
      ]),
    );

    try {
      const wf = await start(${camel}Workflow, [orgId, run.id]);
      await db.withOrg(orgId, (tx) =>
        tx.query(\`update runs set workflow_run_id = $2 where id = $1\`, [run.id, wf.runId]),
      );
    } catch (err) {
      await db.withOrg(orgId, (tx) =>
        tx.query(\`update runs set status = 'failed', halt_reason = 'could not start workflow' where id = $1\`, [run.id]),
      );
      throw err;
    }
    return { id: run.id, statusPath: statusPath(run.id) };
  },
});
`,

  [`workflows/${name}.ts`]: `import { generateText } from "ai";
import { createHook } from "workflow";
import { getDeps } from "@/src/deps";
import { approvalToken, recordDecision, requestApproval } from "@/src/nodes/approval";
import { trackRun } from "@/src/nodes/track";
import { usageOfCall } from "@/src/nodes/usage";
import { loadArtifact, runNode, type NodeOutcome } from "@/src/run-node";
import type { ApprovalDecision, RunReport } from "@/src/schemas";

/**
 * The spine of ${name}. The order of steps is fixed here in code; no model decides what runs next.
 *
 *   work -> [durable pause for a person] -> act -> track
 *
 * Steps pass only ids. Each step reads what it needs from the database.
 * Rules: docs/AGENT_STANDARD.md.
 */
export async function ${camel}Workflow(orgId: string, runId: string): Promise<RunReport> {
  "use workflow";

  try {
    const { halted } = await workStep(orgId, runId);
    if (halted) return await trackStep(orgId, runId, "halted", halted);

    // Durable pause. The run holds no process here until respondToApproval() resumes the hook.
    const hook = createHook<ApprovalDecision>({ token: approvalToken(runId) });
    await hook.getConflict();
    await requestApprovalStep(orgId, runId);
    const decision = await hook;

    const outcome = await recordDecisionStep(orgId, runId, decision);
    if (outcome !== "approved") return await trackStep(orgId, runId, "rejected");

    await actStep(orgId, runId);
    return await trackStep(orgId, runId, "published");
  } catch (err) {
    await markFailedStep(orgId, runId);
    throw err;
  }
}

// A model step. It MUST go through runNode: that is what applies the budget gate,
// the trace span, the ledger row and the saved artifact.
async function workStep(orgId: string, runId: string): Promise<NodeOutcome> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const [run] = await db.withOrg(orgId, (tx) =>
    tx.query<{ topic: string }>(\`select topic from runs where id = $1\`, [runId]),
  );
  if (!run) throw new Error(\`run \${runId} not found\`);
  return runNode(
    { db, limits, prices, orgId, runId },
    // TODO: runStatus and artifactKind must be values the runs / run_artifacts check
    // constraints allow. Add your own in a migration when this agent gets its own table.
    { name: "${name}-work", runStatus: "drafting", artifactKind: "draft" },
    async () => {
      // TODO: the real node. Put the logic in src/nodes/ as a pure function and call it here.
      // If this step reads web or other third-party content, treat that content as data and
      // give this step no side-effecting tool (no cms, nothing that sends or spends).
      // If it writes text that will be published, follow the Fact / claim-check pattern.
      const result = await generateText({ model, prompt: \`Write one sentence about: \${run.topic}\` });
      return { artifact: { text: result.text }, usage: usageOfCall(result) };
    },
  );
}

async function requestApprovalStep(orgId: string, runId: string) {
  "use step";
  await getDeps().db.withOrg(orgId, (tx) => requestApproval(tx, { orgId, runId }));
}

async function recordDecisionStep(orgId: string, runId: string, decision: ApprovalDecision) {
  "use step";
  return getDeps().db.withOrg(orgId, (tx) => recordDecision(tx, runId, decision));
}

// The side effect. It gets no model and reads only what an earlier step saved.
async function actStep(orgId: string, runId: string) {
  "use step";
  const { db } = getDeps();
  const work = await loadArtifact<{ text: string }>(db, orgId, runId, "draft");
  // TODO: the real side effect (publish, send, spend). A step can run more than once, so it
  // MUST be idempotent: write an outbox row with an idempotency key in one transaction, then
  // dispatch it with the same key. Copy src/nodes/publish.ts (enqueuePublish + dispatchPublish).
  void work;
}

async function trackStep(
  orgId: string,
  runId: string,
  outcome: RunReport["outcome"],
  reason?: string,
): Promise<RunReport> {
  "use step";
  return getDeps().db.withOrg(orgId, (tx) => trackRun(tx, { orgId, runId, outcome, reason }));
}

async function markFailedStep(orgId: string, runId: string) {
  "use step";
  await getDeps().db.withOrg(orgId, (tx) =>
    tx.query(\`update runs set status = 'failed', updated_at = now() where id = $1\`, [runId]),
  );
}
`,

  [`tests/${name}.test.ts`]: `import { describe, expect, it } from "vitest";
import { validateCapability } from "@/src/capability";
import { ${camel} } from "@/src/capabilities/${name}";

describe("${name} capability", () => {
  it("conforms to the capability contract", () => {
    expect(validateCapability(${camel})).toEqual([]);
  });

  it("rejects bad input before anything is created", () => {
    expect(${camel}.inputSchema.safeParse({}).success).toBe(false);
    expect(${camel}.inputSchema.safeParse({ topic: "A real topic" }).success).toBe(true);
  });

  // TODO: test each node as a pure function (see tests/content-nodes.test.ts), and the
  // whole workflow on the durable runtime (see tests/workflow.integration.test.ts).
});
`,
};

const clash = Object.keys(files).filter((f) => existsSync(path.join(root, f)));
if (clash.length) {
  console.error(`Not written, because these already exist:\n  ${clash.join("\n  ")}`);
  process.exit(1);
}
for (const [file, content] of Object.entries(files)) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
  console.log(`created ${file}`);
}

console.log(`
Next:
  1. Implement the nodes and steps marked TODO in workflows/${name}.ts.
  2. Register it: add \`${camel}\` to the list in src/capabilities/index.ts.
  3. Give it a way to start and a status page (see "How to add an agent" in docs/AGENT_STANDARD.md).
  4. pnpm typecheck && pnpm test
`);
