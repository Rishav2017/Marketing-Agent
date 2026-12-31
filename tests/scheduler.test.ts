import { describe, expect, it } from "vitest";
import { loadCalendar } from "@/src/schedule/calendar";
import { cancelSchedule, dropStaleSchedules, firePost, formatWhen, getTimeZone, instantToZoned, isTimeZone, loadSchedules, schedulePost, setTimeZone, zonedToInstant } from "@/src/schedule/posts";
import type { PublishOutcome } from "@/src/social/publish";
import { createTestDeps, ORG } from "./helpers";

const USER = "00000000-0000-4000-8000-0000000000aa";
const WHO = { orgId: ORG, userId: USER, email: "me@example.com" };
const NOW = new Date("2027-01-04T09:00:00Z");
const LATER = new Date("2027-01-07T10:00:00Z");

async function setup(status = "approved") {
  const t = await createTestDeps();
  const postId = await t.db.withOrg(ORG, async (tx) => {
    const [b] = await tx.query<{ id: string }>(`insert into linkedin_batches (org_id, tone, wanted) values ($1, 'professional', 1) returning id`, [ORG]);
    const [p] = await tx.query<{ id: string }>(
      `insert into linkedin_posts (org_id, batch_id, position, tone, angle, body, original_body, status) values ($1, $2, 1, 'professional', 'Why exports matter', 'Body', 'Body', $3) returning id`,
      [ORG, b.id, status],
    );
    return p.id;
  });
  const row = async (id: string) => (await t.db.withOrg(ORG, (tx) => tx.query<{ status: string; reason: string | null }>(`select status, reason from scheduled_posts where id = $1`, [id])))[0];
  const add = (runAt = LATER, now = NOW) => t.db.withOrg(ORG, (tx) => schedulePost(tx, WHO, "linkedin", postId, runAt, now));
  return { ...t, postId, row, add };
}
const idOf = (o: Awaited<ReturnType<typeof schedulePost>>) => {
  if (typeof o === "string") throw new Error(o);
  return o.id;
};

describe("time zones", () => {
  it("reads a wall-clock time in a zone, and back", () => {
    expect(zonedToInstant("2027-01-07T10:00", "Asia/Kolkata")?.toISOString()).toBe("2027-01-07T04:30:00.000Z");
    expect(zonedToInstant("2027-07-07T10:00", "America/New_York")?.toISOString()).toBe("2027-07-07T14:00:00.000Z");
    expect(instantToZoned(new Date("2027-01-07T04:30:00Z"), "Asia/Kolkata")).toBe("2027-01-07T10:00");
    expect(formatWhen(new Date("2027-01-07T04:30:00Z"), "Asia/Kolkata")).toContain("10:00");
  });
  it("refuses what is not a time or a zone", () => {
    expect(zonedToInstant("tomorrow", "UTC")).toBeNull();
    expect(zonedToInstant("2027-13-40T10:00", "UTC")).toBeNull();
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone(7)).toBe(false);
  });
  it("keeps one zone per organisation, UTC until one is picked", async () => {
    const t = await createTestDeps();
    expect(await t.db.withOrg(ORG, getTimeZone)).toBe("UTC");
    await t.db.withOrg(ORG, (tx) => setTimeZone(tx, ORG, "Asia/Kolkata"));
    await t.db.withOrg(ORG, (tx) => setTimeZone(tx, ORG, "Europe/Berlin"));
    expect(await t.db.withOrg(ORG, getTimeZone)).toBe("Europe/Berlin");
  });
});

describe("scheduling a post", () => {
  it("schedules only an approved post, in the future, within the limit", async () => {
    const t = await setup();
    expect(await t.add(new Date("2027-01-04T08:59:00Z"))).toBe("past");
    expect(await t.add(new Date("2027-03-04T09:00:00Z"))).toBe("too-far");
    const id = idOf(await t.add());
    expect((await t.row(id)).status).toBe("scheduled");
    const draft = await setup("draft");
    expect(await draft.add()).toBe("not-approved");
  });

  it("a new time replaces the old one: a post waits for one time only", async () => {
    const t = await setup();
    const first = idOf(await t.add());
    await t.db.withOrg(ORG, (tx) => tx.query(`update scheduled_posts set workflow_run_id = 'run-1' where id = $1`, [first]));
    const second = await t.add(new Date("2027-01-08T10:00:00Z"));
    expect(typeof second === "object" && second.replaced).toEqual(["run-1"]);
    expect((await t.row(first)).status).toBe("cancelled");
    const waiting = await t.db.withOrg(ORG, (tx) => loadSchedules(tx, "linkedin", [t.postId]));
    expect(waiting.get(t.postId)?.run_at.toISOString()).toBe("2027-01-08T10:00:00.000Z");
  });

  it("is taken off the schedule when cancelled, or when the post is no longer approved", async () => {
    const t = await setup();
    const id = idOf(await t.add());
    expect(await t.db.withOrg(ORG, (tx) => dropStaleSchedules(tx, "linkedin"))).toEqual([]);
    expect((await t.row(id)).status).toBe("scheduled");
    await t.db.withOrg(ORG, (tx) => tx.query(`update linkedin_posts set status = 'draft' where id = $1`, [t.postId]));
    await t.db.withOrg(ORG, (tx) => dropStaleSchedules(tx, "linkedin"));
    expect((await t.row(id)).status).toBe("cancelled");

    const u = await setup();
    const other = idOf(await u.add());
    await u.db.withOrg(ORG, (tx) => cancelSchedule(tx, "linkedin", u.postId));
    expect((await u.row(other)).status).toBe("cancelled");
  });
});

describe("when the time arrives", () => {
  const publisher = (outcome: PublishOutcome | "not-configured" | Error) => {
    const calls: { channel: string; userId: string; postId: string }[] = [];
    return {
      calls,
      publish: async (channel: string, who: { userId: string }, postId: string) => {
        calls.push({ channel, userId: who.userId, postId });
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    };
  };

  it("posts once, as the person who scheduled it", async () => {
    const t = await setup();
    const id = idOf(await t.add());
    const p = publisher("posted");
    expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("done");
    // A second wake-up finds nothing to claim.
    expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("nothing");
    expect(p.calls).toEqual([{ channel: "linkedin", userId: USER, postId: t.postId }]);
    expect((await t.row(id)).status).toBe("done");
  });

  it("does nothing before its time, or once cancelled", async () => {
    const t = await setup();
    const id = idOf(await t.add());
    const p = publisher("posted");
    expect(await firePost(t.db, ORG, id, NOW, p.publish)).toBe("nothing");
    await t.db.withOrg(ORG, (tx) => cancelSchedule(tx, "linkedin", t.postId));
    expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("nothing");
    expect(p.calls).toEqual([]);
  });

  it("records why a post was missed, and never tries again", async () => {
    for (const [outcome, word] of [["not-connected", "not connected"], ["expired", "sign-in"], ["daily-cap", "limit"], ["rejected", "refused"], ["not-found", "no longer approved"], ["not-configured", "not set up"]] as const) {
      const t = await setup();
      const id = idOf(await t.add());
      const p = publisher(outcome);
      expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("missed");
      expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("nothing");
      expect(p.calls).toHaveLength(1);
      const row = await t.row(id);
      expect(row.status).toBe("missed");
      expect(row.reason).toContain(word);
    }
  }, 60_000);

  it("marks it unclear when there is no clear answer, or the send throws", async () => {
    for (const outcome of ["unconfirmed", new Error("socket hang up")] as const) {
      const t = await setup();
      const id = idOf(await t.add());
      const p = publisher(outcome);
      expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("unclear");
      expect(await firePost(t.db, ORG, id, LATER, p.publish)).toBe("nothing");
      expect((await t.row(id)).status).toBe("unclear");
    }
  }, 60_000);

  it("does not post when it wakes many hours late", async () => {
    const t = await setup();
    const id = idOf(await t.add());
    const p = publisher("posted");
    expect(await firePost(t.db, ORG, id, new Date("2027-01-07T17:00:00Z"), p.publish)).toBe("missed");
    expect(p.calls).toEqual([]);
    expect((await t.row(id)).reason).toContain("late");
  });
});

describe("calendar", () => {
  it("shows what is scheduled, what was missed and what was posted, in order", async () => {
    const t = await setup();
    const id = idOf(await t.add());
    const range = [new Date("2027-01-01T00:00:00Z"), new Date("2027-02-01T00:00:00Z")] as const;
    let items = await t.db.withOrg(ORG, (tx) => loadCalendar(tx, ...range));
    expect(items.map((i) => [i.kind, i.title, i.href])).toEqual([["scheduled", "LinkedIn: Why exports matter", "/linkedin?show=approved"]]);

    await firePost(t.db, ORG, id, LATER, async () => "rejected");
    items = await t.db.withOrg(ORG, (tx) => loadCalendar(tx, ...range));
    expect(items[0].kind).toBe("missed");

    await t.db.withOrg(ORG, (tx) => tx.query(`update linkedin_posts set status = 'posted', decided_at = '2027-01-09T08:00:00Z' where id = $1`, [t.postId]));
    items = await t.db.withOrg(ORG, (tx) => loadCalendar(tx, ...range));
    expect(items.map((i) => i.kind)).toEqual(["missed", "posted"]);
    // Outside the range: nothing.
    expect(await t.db.withOrg(ORG, (tx) => loadCalendar(tx, new Date("2026-01-01T00:00:00Z"), new Date("2026-02-01T00:00:00Z")))).toEqual([]);
  });
});
