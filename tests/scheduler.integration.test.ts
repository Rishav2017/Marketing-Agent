import { afterEach, describe, expect, it } from "vitest";
import { start } from "workflow/api";
import { setDeps } from "@/src/deps";
import { cancelSchedule, schedulePost } from "@/src/schedule/posts";
import { scheduledPostWorkflow } from "@/workflows/scheduled-post";
import { createTestDeps, ORG } from "./helpers";

const WHO = { orgId: ORG, userId: "00000000-0000-4000-8000-0000000000aa", email: "me@example.com" };

async function setup() {
  const t = await createTestDeps();
  setDeps(t.deps);
  const postId = await t.db.withOrg(ORG, async (tx) => {
    const [b] = await tx.query<{ id: string }>(`insert into linkedin_batches (org_id, tone, wanted) values ($1, 'professional', 1) returning id`, [ORG]);
    const [p] = await tx.query<{ id: string }>(
      `insert into linkedin_posts (org_id, batch_id, position, tone, angle, body, original_body, status) values ($1, $2, 1, 'professional', 'An angle', 'Body', 'Body', 'approved') returning id`,
      [ORG, b.id],
    );
    return p.id;
  });
  const runAt = new Date(Date.now() + 3000);
  const made = await t.db.withOrg(ORG, (tx) => schedulePost(tx, WHO, "linkedin", postId, runAt, new Date()));
  if (typeof made === "string") throw new Error(made);
  const row = async () => (await t.db.withOrg(ORG, (tx) => tx.query<{ status: string; reason: string | null }>(`select status, reason from scheduled_posts where id = $1`, [made.id])))[0];
  const post = async () => (await t.db.withOrg(ORG, (tx) => tx.query<{ status: string }>(`select status from linkedin_posts where id = $1`, [postId])))[0].status;
  return { ...t, postId, id: made.id, runAt, row, post };
}

afterEach(() => setDeps(undefined));

describe("scheduled post workflow", () => {
  it("sleeps until the time, then fires once and records the outcome", async () => {
    const t = await setup();
    const run = await start(scheduledPostWorkflow, [ORG, t.id, t.runAt.toISOString()]);
    // Still waiting: nothing has happened to the row or the post.
    expect((await t.row()).status).toBe("scheduled");
    // The app's settings are not present in tests, so the send cannot happen: the time ends
    // without a post, with a reason, and the post is untouched.
    const outcome = await run.returnValue;
    expect(["missed", "unclear"]).toContain(outcome);
    expect(Date.now()).toBeGreaterThanOrEqual(t.runAt.getTime());
    const row = await t.row();
    expect(row.status).toBe(outcome);
    expect(row.reason).toBeTruthy();
    expect(await t.post()).toBe("approved");
  });

  it("does nothing when the time was cancelled while it slept", async () => {
    const t = await setup();
    const run = await start(scheduledPostWorkflow, [ORG, t.id, t.runAt.toISOString()]);
    await t.db.withOrg(ORG, (tx) => cancelSchedule(tx, "linkedin", t.postId));
    expect(await run.returnValue).toBe("nothing");
    expect((await t.row()).status).toBe("cancelled");
    expect(await t.post()).toBe("approved");
  });
});
