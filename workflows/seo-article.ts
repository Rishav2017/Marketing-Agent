import { createHook } from "workflow";
import { loadBrand } from "@/src/brand/brand";
import { getDeps } from "@/src/deps";
import { approvalToken, recordDecision, requestApproval } from "@/src/nodes/approval";
import { briefNode } from "@/src/nodes/brief";
import { checksNode } from "@/src/nodes/checks";
import { draftNode } from "@/src/nodes/draft";
import { dispatchPublish, enqueuePublish } from "@/src/nodes/publish";
import { researchNode } from "@/src/nodes/research";
import { loadSupportLink, withSupportLink } from "@/src/nodes/support-link";
import { trackRun } from "@/src/nodes/track";
import { loadArtifact, runNode, type NodeOutcome } from "@/src/run-node";
import { claimCheckNode } from "@/src/nodes/claim-check";
import type {
  ApprovalDecision,
  Brief,
  ClaimCheckReport,
  Draft,
  ResearchPayload,
  RunInput,
  RunReport,
} from "@/src/schemas";

/**
 * The spine. The order is fixed here in code; no model decides what runs next.
 *
 *   research -> brief -> (draft -> claim check, at most 3 times) -> checks
 *            -> [durable pause] -> publish -> track
 *
 * A draft that cannot be grounded in the research never reaches approval.
 *
 * Steps pass only ids; each step reads what it needs from the database.
 */
export async function seoArticleWorkflow(orgId: string, runId: string): Promise<RunReport> {
  "use workflow";

  try {
    for (const step of [researchStep, briefStep]) {
      const { halted } = await step(orgId, runId);
      if (halted) return await trackStep(orgId, runId, "halted", halted);
    }

    // Bounded revision loop: the first draft plus at most MAX_REVISIONS rewrites.
    let grounded = false;
    for (let attempt = 1; attempt <= 1 + MAX_REVISIONS && !grounded; attempt++) {
      const drafted = await draftStep(orgId, runId, attempt);
      if (drafted.halted) return await trackStep(orgId, runId, "halted", drafted.halted);
      const checked = await claimCheckStep(orgId, runId, attempt);
      if (checked.halted) return await trackStep(orgId, runId, "halted", checked.halted);
      grounded = checked.passed;
    }
    // Still ungrounded: stop for a person. No approval is requested, so nothing can be published.
    if (!grounded) return await trackStep(orgId, runId, "needs_human", "ungrounded_draft");

    const { halted } = await checksStep(orgId, runId);
    if (halted) return await trackStep(orgId, runId, "halted", halted);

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

const MAX_REVISIONS = 2;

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
      const { payload, usage } = await researchNode(input, {
        model,
        tools: researchTools,
        maxSteps: Math.min(limits.researchMaxSteps, left.modelSteps),
        remainingCostUsd: left.costUsd,
        prices,
      });
      return { artifact: payload, usage };
    },
  );
}
// A retry would re-run the whole agent loop; let it fail instead.
researchStep.maxRetries = 1;

async function briefStep(orgId: string, runId: string): Promise<NodeOutcome> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  const research = await loadArtifact<ResearchPayload>(db, orgId, runId, "research");
  return runNode(
    { db, limits, prices, orgId, runId },
    { name: "brief", runStatus: "briefing", artifactKind: "brief" },
    async () => {
      const { brief, usage } = await briefNode(input, research, { model });
      return { artifact: brief, usage };
    },
  );
}

// Attempt 1 writes the draft; later attempts rewrite it from the claim check's findings.
// It gets the research payload only to cite from, and refuses to run if research fell short.
async function draftStep(orgId: string, runId: string, attempt: number): Promise<NodeOutcome> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  const brief = await loadArtifact<Brief>(db, orgId, runId, "brief");
  const research = await loadArtifact<unknown>(db, orgId, runId, "research");
  const revision =
    attempt > 1
      ? {
          previous: await loadArtifact<Draft>(db, orgId, runId, "draft"),
          failures: (await loadArtifact<ClaimCheckReport>(db, orgId, runId, "claim_check")).failures,
        }
      : undefined;
  return runNode(
    { db, limits, prices, orgId, runId },
    { name: attempt > 1 ? "draft-revision" : "draft", runStatus: "drafting", artifactKind: "draft" },
    async () => {
      // The brand is read from its stores: the voice guide, who the reader is, and what was tried before.
      const brand = await db.withOrg(orgId, (tx) => loadBrand(tx, { channel: "seo" }));
      const { draft, usage } = await draftNode(input, brief, research, { model, revision, brand });
      // A supporting article links to the article it supports. Code adds the line; the blocks the
      // claim check reads are the model's, unchanged.
      const link = await db.withOrg(orgId, (tx) => loadSupportLink(tx, runId));
      return { artifact: { ...withSupportLink(draft, link), voiceVersion: brand.voiceVersion }, usage };
    },
  );
}

// The grounding gate. Its result decides whether the run may go on.
async function claimCheckStep(
  orgId: string,
  runId: string,
  attempt: number,
): Promise<NodeOutcome & { passed: boolean }> {
  "use step";
  const { db, model, limits, prices } = getDeps();
  const input = await loadInput(orgId, runId);
  const draft = await loadArtifact<Draft>(db, orgId, runId, "draft");
  const research = await loadArtifact<ResearchPayload>(db, orgId, runId, "research");
  const brief = await loadArtifact<Brief>(db, orgId, runId, "brief");
  let passed = false;
  const outcome = await runNode(
    { db, limits, prices, orgId, runId },
    { name: "claim-check", runStatus: "checking", artifactKind: "claim_check" },
    async () => {
      const { report, usage } = await claimCheckNode(
        { keyword: input.keyword, keywordsToInclude: brief.keywordsToInclude },
        draft,
        research.facts,
        attempt,
        { model },
      );
      passed = report.passed;
      return { artifact: report, usage };
    },
  );
  return { ...outcome, passed };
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
      // Judged against the same guide the draft was written with.
      const { voice } = await db.withOrg(orgId, (tx) => loadBrand(tx));
      const { report, usage } = await checksNode(input, draft, brief, { model, voice });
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
