import { waitForHook } from "@workflow/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { resumeHook, start } from "workflow/api";
import { setDeps } from "@/src/deps";
import { approvalToken } from "@/src/nodes/approval";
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
  return { ...t, runId, status, count };
}

afterEach(() => setDeps(undefined));

describe("seo article workflow", () => {
  it("pauses durably at approval, then publishes exactly once when approved", async () => {
    const t = await setup();
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);

    await waitForHook(run, { token: approvalToken(t.runId) });
    // Suspended: everything up to checks is done, nothing has been published.
    await expect.poll(t.status).toBe("awaiting_approval");
    expect(await t.count("run_artifacts")).toBe(4);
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

  it("still asks for approval when checks fail, showing the failures", async () => {
    const t = await setup({ fake: { brandVoice: { passed: false, issues: ["Hype words"] } } });
    const run = await start(seoArticleWorkflow, [ORG, t.runId]);
    await waitForHook(run, { token: approvalToken(t.runId) });
    await resumeHook(approvalToken(t.runId), { approved: false, decidedBy: "e@example.com", comment: "" });
    const report = await run.returnValue;
    expect(report.checksPassed).toBe(false);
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
