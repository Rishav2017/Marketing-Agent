import { createHook } from "workflow";
import { getDeps } from "@/src/deps";
import { approvalToken, recordDecision, requestApproval } from "@/src/nodes/approval";
import { briefNode } from "@/src/nodes/brief";
import { checksNode } from "@/src/nodes/checks";
import { draftNode } from "@/src/nodes/draft";
import { dispatchPublish, enqueuePublish } from "@/src/nodes/publish";
import { researchNode } from "@/src/nodes/research";
import { trackRun } from "@/src/nodes/track";
import { loadArtifact, runNode, type NodeOutcome } from "@/src/run-node";
import type { ApprovalDecision, Brief, Draft, ResearchDossier, RunInput, RunReport } from "@/src/schemas";

/**
 * The spine. The order is fixed here in code; no model decides what runs next.
 *
 *   research -> brief -> draft -> checks -> [durable pause] -> publish -> track
 *
 * Steps pass only ids; each step reads what it needs from the database.
 */
export async function seoArticleWorkflow(orgId: string, runId: string): Promise<RunReport> {
  "use workflow";

  try {
    for (const step of [researchStep, briefStep, draftStep, checksStep]) {
      const { halted } = await step(orgId, runId);
      if (halted) return await trackStep(orgId, runId, "halted", halted);
    }

    // Durable pause. The run is suspended here, holding no process, until
    // respondToApproval() resumes this hook, whether that is minutes or days later.
    const hook = createHook<ApprovalDecision>({ token: approvalToken(runId) });
    await hook.getConflict();
    await requestApprovalStep(orgId, runId);
    const decision = await hook;

    const outcome = await recordDecisionStep(orgId, runId, decision);
    if (outcome !== "approved") return await trackStep(orgId, runId, "rejected");

    const outboxId = await enqueuePublishStep(orgId, runId);
    await dispatchPublishStep(orgId, outboxId);
    return await trackStep(orgId, runId, "published");
  } catch (err) {
    // A step ran out of retries. Record it so the run is not left looking busy.
    await markFailedStep(orgId, runId);
    throw err;
  }
}

async function loadInput(orgId: string, runId: string): Promise<RunInput> {
  const [run] = await getDeps().db.withOrg(orgId, (tx) =>
    tx.query<RunInput>(`select topic, keyword, competitors from runs where id = $1`, [runId]),
  );
  if (!run) throw new Error(`run ${runId} not found`);
  return run;
}

// The only step that runs an agent, and the only one given the research tools.
async function researchStep(orgId: string, runId: string): Promise<NodeOutcome> {
  "use step";
  const { db, model, researchTools, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  return runNode(
    { db, limits, prices, orgId, runId },
    { name: "research", runStatus: "researching", artifactKind: "research" },
    async (left) => {
      const { dossier, usage } = await researchNode(input, {
        model,
        tools: researchTools,
        maxSteps: Math.min(limits.researchMaxSteps, left.modelSteps),
        remainingCostUsd: left.costUsd,
        prices,
      });
      return { artifact: dossier, usage };
    },
  );
}
// A retry would re-run the whole agent loop; let it fail instead.
researchStep.maxRetries = 1;

async function briefStep(orgId: string, runId: string): Promise<NodeOutcome> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  const dossier = await loadArtifact<ResearchDossier>(db, orgId, runId, "research");
  return runNode(
    { db, limits, prices, orgId, runId },
    { name: "brief", runStatus: "briefing", artifactKind: "brief" },
    async () => {
      const { brief, usage } = await briefNode(input, dossier, { model });
      return { artifact: brief, usage };
    },
  );
}

async function draftStep(orgId: string, runId: string): Promise<NodeOutcome> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  const brief = await loadArtifact<Brief>(db, orgId, runId, "brief");
  return runNode(
    { db, limits, prices, orgId, runId },
    { name: "draft", runStatus: "drafting", artifactKind: "draft" },
    async () => {
      const { draft, usage } = await draftNode(input, brief, { model });
      return { artifact: draft, usage };
    },
  );
}

async function checksStep(orgId: string, runId: string): Promise<NodeOutcome> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  const brief = await loadArtifact<Brief>(db, orgId, runId, "brief");
  const draft = await loadArtifact<Draft>(db, orgId, runId, "draft");
  return runNode(
    { db, limits, prices, orgId, runId },
    { name: "checks", runStatus: "checking", artifactKind: "checks" },
    async () => {
      const { report, usage } = await checksNode(input, draft, brief, { model });
      return { artifact: report, usage };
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

async function enqueuePublishStep(orgId: string, runId: string) {
  "use step";
  const { db } = getDeps();
  const draft = await loadArtifact<Draft>(db, orgId, runId, "draft");
  const { outboxId } = await db.withOrg(orgId, (tx) => enqueuePublish(tx, { orgId, runId, draft }));
  return outboxId;
}

// The only step that touches the CMS. It gets no model and no research tools.
async function dispatchPublishStep(orgId: string, outboxId: string) {
  "use step";
  const { db, cms } = getDeps();
  return dispatchPublish(db, { orgId, outboxId }, cms);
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
    tx.query(`update runs set status = 'failed', updated_at = now() where id = $1`, [runId]),
  );
}
