import { waitForHook } from "@workflow/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { resumeHook, start } from "workflow/api";
import { setDeps } from "@/src/deps";
import { approvalToken } from "@/src/nodes/approval";
import { saveVoice } from "@/src/brand/voice";
import { seoArticle } from "@/src/capabilities/seo-article";
import { seoArticleWorkflow } from "@/workflows/seo-article";
import { createRun, createTestDeps, ORG } from "./helpers";

async function setup(opts: Parameters<typeof createTestDeps>[0] = {}) {
  const t = await createTestDeps(opts);
  setDeps(t.deps);
  const runId = await createRun(t.db);
  const one = async <T>(sql: string) =>
    (await t.db.withOrg(ORG, (tx) => tx.query<T>(sql, [runId])))[0];
  const status = async () => (await one<{ status: string }>(`select status from runs where id = $1`)).status;
  const count = async (table: string) =>
    (await one<{ n: number }>(`select count(*)::int as n from ${table} where run_id = $1`)).n;
  const nodes = async () =>
    (await t.db.withOrg(ORG, (tx) => tx.query<{ node: string }>(`select node from node_runs where run_id = $1 order by created_at`, [runId]))).map((r) => r.node);
  const artifact = async <T = unknown>(kind: string) =>
    (await t.db.withOrg(ORG, (tx) => tx.query<{ content: T }>(`select content from run_artifacts where run_id = $1 and kind = $2`, [runId, kind])))[0]?.content as T;
  return { ...t, runId, status, count, nodes, artifact };
}

afterEach(() => setDeps(undefined));

describe("seo article workflow", () => {
  it("pauses durably at approval, then publishes exactly once when approved", async () => {
    const t = await setup();
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);

    await waitForHook(run, { token: approvalToken(t.runId) });
    // Suspended: everything up to checks is done, nothing has been published.
    await expect.poll(t.status).toBe("awaiting_approval");
    // research, brief, draft, claim_check, checks
    expect(await t.count("run_artifacts")).toBe(5);
    expect(await t.count("outbox")).toBe(0);
    expect(t.cms.publishCalls).toBe(0);
    expect(await run.status).not.toBe("completed");

    await resumeHook(approvalToken(t.runId), { approved: true, decidedBy: "editor@example.com", comment: "ok" });
    // A second approval (double click, replayed request) must not publish again.
    await resumeHook(approvalToken(t.runId), { approved: true, decidedBy: "editor@example.com", comment: "ok" }).catch(
      () => {},
    );

    const report = await run.returnValue;
    expect(report.outcome).toBe("published");
    expect(report.url).toContain("stub-cms.example");
    expect(await t.status()).toBe("published");
    expect(t.cms.publishCalls).toBe(1);
    expect(t.cms.posts.size).toBe(1);
    expect(await t.count("outbox")).toBe(1);
    expect(await t.count("publications")).toBe(1);
  });

  it("writes and checks with the organisation's own voice guide, and the draft records which version", async () => {
    const t = await setup();
    await t.db.withOrg(ORG, (tx) => saveVoice(tx, ORG, { guide: "Write like a patient engineer.", always: [], never: ["Exclamation marks"] }, "owner@acme.test"));
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    await expect.poll(t.status).toBe("awaiting_approval");

    expect((await t.artifact<{ voiceVersion: number | null }>("draft")).voiceVersion).toBe(1);
    const prompts = t.model.doGenerateCalls.map((c) => JSON.stringify(c.prompt));
    for (const node of ["[node:draft]", "[node:checks]"]) {
      const prompt = prompts.find((p) => p.includes(node))!;
      expect(prompt).toContain("Write like a patient engineer.");
      expect(prompt).toContain("Exclamation marks");
    }
    // The grounding gate ran on that draft before the checks, as always.
    expect(await t.nodes()).toEqual(["research", "brief", "draft", "claim-check", "checks"]);
    expect((await t.artifact<{ passed: boolean }>("claim_check")).passed).toBe(true);
  });

  it("a supporting article links to the article it supports: code adds the line, the claim check reads the model's blocks", async () => {
    const t = await setup();
    // The article being supported: published, at an address of this organisation.
    const target = await t.db.withOrg(ORG, async (tx) => {
      const [r] = await tx.query<{ id: string }>(`insert into runs (org_id, topic, keyword, status) values ($1, 'How to pick an AI app builder', 'ai app builder', 'published') returning id`, [ORG]);
      const [o] = await tx.query<{ id: string }>(`insert into outbox (org_id, run_id, kind, idempotency_key, payload) values ($1, $2, 'cms.publish', 'k-target', '{}') returning id`, [ORG, r.id]);
      await tx.query(`insert into publications (org_id, run_id, outbox_id, external_id, url) values ($1, $2, $3, 'ext', 'https://acme.com/blog/ai-app-builder')`, [ORG, r.id, o.id]);
      return r.id;
    });
    await t.db.withOrg(ORG, (tx) =>
      tx.query(`update runs set source = $2::text::jsonb where id = $1`, [t.runId, JSON.stringify({ kind: "supporting_article", runId: target, keyword: "ai app builder" })]),
    );
    const LINE = "Related reading: [How to pick an AI app builder](https://acme.com/blog/ai-app-builder)";

    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    await expect.poll(t.status).toBe("awaiting_approval");

    // What the reviewer is shown before approving ends with the link, once.
    const draft = await t.artifact<{ bodyMarkdown: string; blocks: { text: string }[]; supports: { runId: string } }>("draft");
    expect(draft.bodyMarkdown.endsWith(`\n\n${LINE}`)).toBe(true);
    expect(draft.bodyMarkdown.match(/Related reading:/g)).toHaveLength(1);
    expect(draft.supports.runId).toBe(target);
    // The model's blocks carry no link: the grounding gate checked exactly what the model wrote, and passed.
    expect(draft.blocks.some((b) => /Related reading|acme\.com/.test(b.text))).toBe(false);
    expect((await t.artifact<{ passed: boolean }>("claim_check")).passed).toBe(true);
    // Nothing is published until a person approves.
    expect(t.cms.publishCalls).toBe(0);

    await resumeHook(approvalToken(t.runId), { approved: true, decidedBy: "editor@example.com", comment: "ok" });
    expect((await run.returnValue).outcome).toBe("published");
    expect(t.cms.publishCalls).toBe(1);
    // What was sent to the CMS is the body the reviewer approved, link included.
    const sent = await t.db.withOrg(ORG, (tx) => tx.query<{ payload: { bodyMarkdown: string }; status: string }>(`select payload, status from outbox where run_id = $1`, [t.runId]));
    expect(sent.map((o) => [o.status, o.payload.bodyMarkdown === draft.bodyMarkdown])).toEqual([["sent", true]]);
  });

  it("does not publish when rejected", async () => {
    const t = await setup();
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    await resumeHook(approvalToken(t.runId), { approved: false, decidedBy: "editor@example.com", comment: "no" });

    const report = await run.returnValue;
    expect(report.outcome).toBe("rejected");
    expect(t.cms.publishCalls).toBe(0);
    expect(await t.count("outbox")).toBe(0);
  });

  it("still asks for approval when an SEO check fails, showing the failure", async () => {
    const t = await setup({ fake: { draft: { title: "A guide to something else" } } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    await resumeHook(approvalToken(t.runId), { approved: false, decidedBy: "e@example.com", comment: "" });
    const report = await run.returnValue;
    expect(report.checksPassed).toBe(false);
  });

  it("brand voice is a warning: it does not fail the checks or send the draft back", async () => {
    const t = await setup({ fake: { brandVoice: { passed: false, issues: ["Hype words"] } } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    expect(await t.nodes()).toEqual(["research", "brief", "draft", "claim-check", "checks"]);
    await resumeHook(approvalToken(t.runId), { approved: false, decidedBy: "e@example.com", comment: "" });
    const report = await run.returnValue;
    expect(report.checksPassed).toBe(true);
  });

  it("a fabricated claim is rejected, revised twice, then the run needs a human and is never published", async () => {
    const t = await setup({ fake: { draftMode: "fabricated" } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);

    const report = await run.returnValue;
    expect(report).toMatchObject({ outcome: "needs_human", reason: "ungrounded_draft" });
    expect(await t.status()).toBe("needs_human");
    // One draft and exactly two revisions, each followed by the gate. Brand voice and SEO checks never ran.
    expect(await t.nodes()).toEqual([
      "research", "brief",
      "draft", "claim-check",
      "draft-revision", "claim-check",
      "draft-revision", "claim-check",
    ]);
    const gate = await t.artifact<{ passed: boolean; attempt: number; failures: { kind: string; text: string }[] }>("claim_check");
    expect(gate).toMatchObject({ passed: false, attempt: 3 });
    expect(gate.failures[0]).toMatchObject({ kind: "uncited_number" });
    expect(gate.failures[0].text).toContain("90% of teams");
    // Nothing downstream happened: no approval was requested, so nothing could be published.
    expect(await t.count("approvals")).toBe(0);
    expect(await t.count("outbox")).toBe(0);
    expect(await t.count("publications")).toBe(0);
    expect(t.cms.publishCalls).toBe(0);
    await expect(resumeHook(approvalToken(t.runId), { approved: true, decidedBy: "e@example.com", comment: "" })).rejects.toThrow();
    expect(t.cms.publishCalls).toBe(0);
  });

  it("a draft that is fixed on the first revision goes on to approval", async () => {
    const t = await setup({ fake: { draftMode: "fabricated-once" } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    expect(await t.nodes()).toEqual(["research", "brief", "draft", "claim-check", "draft-revision", "claim-check", "checks"]);
    expect(await t.artifact("claim_check")).toMatchObject({ passed: true, attempt: 2 });
    const draft = await t.artifact<{ bodyMarkdown: string }>("draft");
    expect(draft.bodyMarkdown).not.toContain("90%");
    await resumeHook(approvalToken(t.runId), { approved: false, decidedBy: "e@example.com", comment: "" });
    await run.returnValue;
  });

  it("an unsupported citation and a dangling reference both stop the run", async () => {
    for (const draftMode of ["unsupported", "dangling"] as const) {
      const t = await setup({ fake: { draftMode } });
      const report = await (await start(seoArticleWorkflow, [ORG, t.runId])).returnValue;
      expect(report.outcome, draftMode).toBe("needs_human");
      expect(await t.count("approvals")).toBe(0);
    }
  });

  it("halts at the draft step when research read no competitor page, without drafting", async () => {
    const t = await setup({ fake: { researchSkipsPages: true } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);

    const report = await run.returnValue;
    expect(report).toMatchObject({ outcome: "halted", reason: "research_insufficient" });
    expect(await t.status()).toBe("halted");
    expect(await t.nodes()).toEqual(["research", "brief", "draft"]);
    const [draftRow] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ status: string; model_steps: number; error: string }>(
        `select status, model_steps, error from node_runs where run_id = $1 and node = 'draft'`, [t.runId]),
    );
    expect(draftRow).toEqual({ status: "halted", model_steps: 0, error: "research_insufficient: no competitor page was read" });
    expect(await t.count("approvals")).toBe(0);
    expect(t.cms.publishCalls).toBe(0);
    const kinds = await t.db.withOrg(ORG, (tx) => tx.query<{ kind: string }>(`select kind from run_artifacts where run_id = $1`, [t.runId]));
    expect(kinds.map((k) => k.kind)).not.toContain("draft");
  });

  it("halts the run when the budget is exceeded, before any approval or publish", async () => {
    // Research uses 3 model steps; a budget of 4 lets brief run and stops at draft.
    const t = await setup({ limits: { maxModelSteps: 4 } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);

    const report = await run.returnValue;
    expect(report).toMatchObject({ outcome: "halted", reason: "budget_exceeded", modelSteps: 4 });
    expect(await t.status()).toBe("halted");
    expect(await t.count("approvals")).toBe(0);
    expect(t.cms.publishCalls).toBe(0);
  });
});

describe("seo audit workflow", () => {
  it("crawls, analyses and completes with a health score", async () => {
    const { seoAuditWorkflow } = await import("@/workflows/seo-audit");
    const t = await createTestDeps();
    setDeps(t.deps);
    const auditId = await t.db.withOrg(ORG, async (tx) => {
      const [s] = await tx.query<{ id: string }>(`insert into sites (org_id, domain) values ($1, 'stub.example') returning id`, [ORG]);
      const [a] = await tx.query<{ id: string }>(`insert into audits (org_id, site_id, max_pages) values ($1, $2, 100) returning id`, [ORG, s.id]);
      return a.id;
    });

    const run = await start(seoAuditWorkflow, [ORG, auditId]);
    const result = await run.returnValue;

    expect(result.pages).toBe(5);
    expect(result.findings).toBeGreaterThan(0);
    const [audit] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ status: string; health_score: number }>(`select status, health_score from audits where id = $1`, [auditId]),
    );
    expect(audit).toEqual({ status: "completed", health_score: result.healthScore });
  });
});

describe("starting through the capability", () => {
  it("creates the run, records where it came from, and the workflow reaches approval", async () => {
    const t = await createTestDeps();
    setDeps(t.deps);
    const source = {
      kind: "audit_finding" as const,
      auditId: "11111111-1111-4111-8111-111111111111",
      issueCode: "thin-content",
      url: "https://example.com/thin",
    };
    const started = await seoArticle.createAndStart(ORG, {
      topic: "How to write a content brief",
      keyword: "content brief",
      competitors: [],
      source,
    });
    expect(started.statusPath).toBe(`/runs/${started.id}`);

    const read = async () =>
      (
        await t.db.withOrg(ORG, (tx) =>
          tx.query<{ status: string; source: unknown; workflow_run_id: string | null }>(
            `select status, source, workflow_run_id from runs where id = $1`,
            [started.id],
          ),
        )
      )[0];
    await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("awaiting_approval");
    const row = await read();
    expect(row.source).toEqual(source);
    expect(row.workflow_run_id).toBeTruthy();

    await resumeHook(approvalToken(started.id), { approved: false, decidedBy: "e@example.com", comment: "" });
    await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("rejected");
  });

  it("a run started by hand has no source", async () => {
    const t = await createTestDeps();
    setDeps(t.deps);
    const started = await seoArticle.createAndStart(ORG, { topic: "How to write a content brief", keyword: "content brief", competitors: [] });
    const [row] = await t.db.withOrg(ORG, (tx) => tx.query<{ source: unknown }>(`select source from runs where id = $1`, [started.id]));
    expect(row.source).toBeNull();
    await expect
      .poll(async () => (await t.db.withOrg(ORG, (tx) => tx.query<{ status: string }>(`select status from runs where id = $1`, [started.id])))[0].status, { timeout: 30_000 })
      .toBe("awaiting_approval");
    await resumeHook(approvalToken(started.id), { approved: false, decidedBy: "e@example.com", comment: "" });
  });
});

describe("reddit scan workflow", () => {
  const profile = {
    productName: "Acme Inbox",
    description: "A shared inbox for small support teams.",
    audience: "Support leads",
    keywords: ["shared inbox"],
    competitors: ["Front"],
    subreddits: ["saas"],
  };

  it("refuses to start without a profile and creates nothing", async () => {
    const { redditThreads } = await import("@/src/capabilities/reddit-threads");
    const t = await createTestDeps();
    setDeps(t.deps);
    await expect(redditThreads.createAndStart(ORG, { kind: "ranking" })).rejects.toMatchObject({ name: "NoRedditProfile" });
    expect(await t.db.withOrg(ORG, (tx) => tx.query(`select 1 from reddit_scans`))).toHaveLength(0);
  });

  it("searches, rates every thread and scores them, started through the capability", async () => {
    const { redditThreads } = await import("@/src/capabilities/reddit-threads");
    const { saveProfile } = await import("@/src/reddit/profile");
    const { getRun } = await import("workflow/api");
    const t = await createTestDeps();
    setDeps(t.deps);
    await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, profile));

    const started = await redditThreads.createAndStart(ORG, { kind: "ranking" });
    expect(started.statusPath).toBe(`/reddit/${started.id}`);
    const [row] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ workflow_run_id: string }>(`select workflow_run_id from reddit_scans where id = $1`, [started.id]),
    );
    const result = await getRun(row.workflow_run_id).returnValue;

    // 5 searches (1 keyword, 3 competitor, 1 subreddit): each finds 2 threads of its own, and all share 1.
    expect(t.threadSearch.calls).toHaveLength(5);
    expect(result).toEqual({ threads: 11, scored: 11, opportunities: 6, notRated: 0 });
    const [scan] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ status: string; threads_found: number; stopped_early: string | null }>(
        `select status, threads_found, stopped_early from reddit_scans where id = $1`,
        [started.id],
      ),
    );
    expect(scan).toEqual({ status: "completed", threads_found: 11, stopped_early: null });
    const ledger = await t.db.withOrg(ORG, (tx) => tx.query(`select 1 from node_runs where scan_id = $1`, [started.id]));
    expect(ledger).toHaveLength(11);
  });

  it("stops after three failed ratings in a row when the model is down", async () => {
    const { redditThreads } = await import("@/src/capabilities/reddit-threads");
    const { saveProfile } = await import("@/src/reddit/profile");
    const { getRun } = await import("workflow/api");
    const t = await createTestDeps({ fake: { scoreUnavailable: true } });
    setDeps(t.deps);
    await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, profile));
    const started = await redditThreads.createAndStart(ORG, { kind: "ranking" });
    const [row] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ workflow_run_id: string }>(`select workflow_run_id from reddit_scans where id = $1`, [started.id]),
    );
    expect(await getRun(row.workflow_run_id).returnValue).toMatchObject({ threads: 11, scored: 0, notRated: 11 });
    const [scan] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ status: string; stopped_early: string }>(`select status, stopped_early from reddit_scans where id = $1`, [started.id]),
    );
    expect(scan).toEqual({ status: "completed", stopped_early: "model_unavailable" });
    // Three attempts, not eleven.
    expect(await t.db.withOrg(ORG, (tx) => tx.query(`select 1 from node_runs where scan_id = $1`, [started.id]))).toHaveLength(3);
  });

  it("stops at the budget, keeps what was rated and completes", async () => {
    const { redditScanWorkflow } = await import("@/workflows/reddit-scan");
    const { saveProfile } = await import("@/src/reddit/profile");
    const { buildSearches } = await import("@/src/reddit/searches");
    const t = await createTestDeps({ limits: { maxCostUsd: 0.025 } });
    setDeps(t.deps);
    const scanId = await t.db.withOrg(ORG, async (tx) => {
      await saveProfile(tx, ORG, profile);
      const [s] = await tx.query<{ id: string }>(
        `insert into reddit_scans (org_id, searches) values ($1, $2::text::jsonb) returning id`,
        [ORG, JSON.stringify(buildSearches(profile))],
      );
      return s.id;
    });

    const run = await start(redditScanWorkflow, [ORG, scanId]);
    expect(await run.returnValue).toMatchObject({ threads: 11, scored: 3, notRated: 8 });
    const [scan] = await t.db.withOrg(ORG, (tx) =>
      tx.query<{ status: string; stopped_early: string }>(`select status, stopped_early from reddit_scans where id = $1`, [scanId]),
    );
    expect(scan).toEqual({ status: "completed", stopped_early: "budget_exceeded" });
  });
});
