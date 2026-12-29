import { describe, expect, it } from "vitest";
import { NodeHalt } from "@/src/budget";
import { redact } from "@/src/env";
import { recordDecision, requestApproval } from "@/src/nodes/approval";
import { dispatchPublish, enqueuePublish } from "@/src/nodes/publish";
import { trackRun } from "@/src/nodes/track";
import { runNode } from "@/src/run-node";
import { createStubCms, type Cms } from "@/src/tools/cms";
import { createRun, createTestDb, LIMITS, ORG, OTHER_ORG, PRICES } from "./helpers";

const draft = {
  title: "A guide to content brief",
  slug: "guide-to-content-brief",
  metaDescription: "Learn how to write a content brief with a worked example.",
  bodyMarkdown: "## One\n\nText",
};
const count = async (db: Awaited<ReturnType<typeof createTestDb>>["db"], table: string) =>
  (await db.withOrg(ORG, (tx) => tx.query<{ n: number }>(`select count(*)::int as n from ${table}`)))[0].n;

describe("tenant isolation (RLS)", () => {
  it("an org sees only its own rows, and no org sees nothing", async () => {
    const { db } = await createTestDb();
    const runId = await createRun(db, ORG);
    await createRun(db, OTHER_ORG);

    const mine = await db.withOrg(ORG, (tx) => tx.query<{ id: string }>(`select id from runs`));
    expect(mine.map((r) => r.id)).toEqual([runId]);
    const none = await db.withOrg(null, (tx) => tx.query(`select id from runs`));
    expect(none).toEqual([]);
    const cross = await db.withOrg(OTHER_ORG, (tx) =>
      tx.query(`update runs set topic = 'hijacked' where id = $1 returning id`, [runId]),
    );
    expect(cross).toEqual([]);
  });

  it("rejects writing a row for another org", async () => {
    const { db } = await createTestDb();
    await expect(
      db.withOrg(ORG, (tx) =>
        tx.query(`insert into runs (org_id, topic, keyword) values ($1, 't', 'k')`, [OTHER_ORG]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("approval node", () => {
  it("request is repeatable and the first decision wins", async () => {
    const { db } = await createTestDb();
    const runId = await createRun(db);
    await db.withOrg(ORG, (tx) => requestApproval(tx, { orgId: ORG, runId }));
    await db.withOrg(ORG, (tx) => requestApproval(tx, { orgId: ORG, runId }));
    expect(await count(db, "approvals")).toBe(1);

    const first = await db.withOrg(ORG, (tx) =>
      recordDecision(tx, runId, { approved: true, decidedBy: "a@example.com", comment: "" }),
    );
    const second = await db.withOrg(ORG, (tx) =>
      recordDecision(tx, runId, { approved: false, decidedBy: "b@example.com", comment: "" }),
    );
    expect(first).toBe("approved");
    expect(second).toBe("approved");
  });
});

describe("publish node (outbox + idempotency key)", () => {
  async function setup() {
    const { db } = await createTestDb();
    const runId = await createRun(db);
    const cms = createStubCms();
    const enqueue = () => db.withOrg(ORG, (tx) => enqueuePublish(tx, { orgId: ORG, runId, draft }));
    return { db, runId, cms, enqueue };
  }

  it("enqueueing twice creates one outbox row", async () => {
    const { db, enqueue } = await setup();
    const a = await enqueue();
    const b = await enqueue();
    expect(a.outboxId).toBe(b.outboxId);
    expect(await count(db, "outbox")).toBe(1);
  });

  it("a retried dispatch does not call the CMS again", async () => {
    const { db, cms, enqueue } = await setup();
    const { outboxId } = await enqueue();
    const first = await dispatchPublish(db, { orgId: ORG, outboxId }, cms);
    const second = await dispatchPublish(db, { orgId: ORG, outboxId }, cms);
    expect(second).toEqual(first);
    expect(cms.publishCalls).toBe(1);
    expect(await count(db, "publications")).toBe(1);
  });

  it("double-fire: two dispatches at once publish exactly once", async () => {
    const { db, cms, enqueue } = await setup();
    const { outboxId } = await enqueue();
    const [a, b] = await Promise.all([
      dispatchPublish(db, { orgId: ORG, outboxId }, cms),
      dispatchPublish(db, { orgId: ORG, outboxId }, cms),
    ]);
    expect(a).toEqual(b);
    expect(cms.publishCalls).toBe(1);
    expect(cms.posts.size).toBe(1);
    expect(await count(db, "publications")).toBe(1);
  });

  it("crash after the CMS call: the retry reuses the key and no second post exists", async () => {
    const { db, cms, enqueue } = await setup();
    const { outboxId } = await enqueue();
    let crashed = false;
    const flaky: Cms = {
      async publish(payload, opts) {
        const result = await cms.publish(payload, opts);
        if (!crashed) {
          crashed = true;
          throw new Error("connection lost after publish");
        }
        return result;
      },
    };
    await expect(dispatchPublish(db, { orgId: ORG, outboxId }, flaky)).rejects.toThrow();
    expect(await count(db, "publications")).toBe(0);
    await dispatchPublish(db, { orgId: ORG, outboxId }, flaky);
    expect(cms.posts.size).toBe(1);
    expect(await count(db, "publications")).toBe(1);
  });
});

describe("run budget", () => {
  const usage = { modelSteps: 5, inputTokens: 100_000, outputTokens: 20_000 }; // $0.60
  const node = { name: "brief", runStatus: "briefing", artifactKind: "brief" };

  it("charges each node and halts the run once the step budget is spent", async () => {
    const { db } = await createTestDb();
    const runId = await createRun(db);
    const ctx = { db, limits: { ...LIMITS, maxModelSteps: 5 }, prices: PRICES, orgId: ORG, runId };

    expect(await runNode(ctx, node, async () => ({ artifact: { ok: 1 }, usage }))).toEqual({});
    let ran = false;
    const second = await runNode(ctx, node, async () => {
      ran = true;
      return { artifact: {}, usage };
    });
    expect(second).toEqual({ halted: "budget_exceeded" });
    expect(ran).toBe(false);
  });

  it("halts on the cost budget and still charges a node that halts itself", async () => {
    const { db } = await createTestDb();
    const runId = await createRun(db);
    const ctx = { db, limits: { ...LIMITS, maxCostUsd: 0.5 }, prices: PRICES, orgId: ORG, runId };

    const first = await runNode(ctx, node, async () => {
      throw new NodeHalt("research_incomplete", usage);
    });
    expect(first).toEqual({ halted: "research_incomplete" });
    expect(await runNode(ctx, node, async () => ({ artifact: {}, usage }))).toEqual({
      halted: "budget_exceeded",
    });

    const report = await db.withOrg(ORG, (tx) =>
      trackRun(tx, { orgId: ORG, runId, outcome: "halted", reason: "budget_exceeded" }),
    );
    expect(report.costUsd).toBeCloseTo(0.6);
    expect(report.modelSteps).toBe(5);
  });
});

describe("secrets", () => {
  it("redact masks anything that looks like a secret", () => {
    const out = redact({ ANTHROPIC_API_KEY: "sk-abc", DATABASE_URL: "postgres://u:p@h/db", MARKIE_MODEL_ID: "m" });
    expect(out).toEqual({ ANTHROPIC_API_KEY: "[redacted]", DATABASE_URL: "[redacted]", MARKIE_MODEL_ID: "m" });
  });
});

describe("run input", () => {
  it("rejects two competitor URLs pasted as one comma-joined entry, and non-http URLs", async () => {
    const { RunInput } = await import("@/src/schemas");
    const base = { topic: "A topic", keyword: "kw" };
    expect(RunInput.safeParse({ ...base, competitors: ["https://a.example/,https://b.example/"] }).success).toBe(false);
    expect(RunInput.safeParse({ ...base, competitors: ["file:///etc/passwd"] }).success).toBe(false);
    expect(RunInput.safeParse({ ...base, competitors: ["https://a.example/", "https://b.example/x"] }).success).toBe(true);
  });
});
