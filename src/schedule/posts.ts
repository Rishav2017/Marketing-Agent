import { Temporal } from "temporal-polyfill";
import type { Db, Tx } from "../db/client";
import type { ChannelId } from "../social/channel";
import { CHANNELS } from "../social/channels";
import type { PublishOutcome } from "../social/publish";

/** How far ahead a post can be scheduled. Short enough that a stored sign-in is still likely to work. */
export const MAX_AHEAD_DAYS = 30;
/** A post whose time passed more than this long ago is not sent: late is worse than not at all. */
export const GRACE_HOURS = 6;
/** A row still "running" after this long was interrupted: its outcome is not known. */
export const STALE_RUNNING_MINUTES = 15;

export const isTimeZone = (v: unknown): v is string => {
  if (typeof v !== "string" || v.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

/** The time zones a person can pick from. */
export const timeZones = (): string[] => ["UTC", ...Intl.supportedValuesOf("timeZone")];

/** "2027-01-07T10:00" as a wall-clock time in a zone -> the instant. Null if it is not a time. */
export function zonedToInstant(local: string, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  try {
    return new Date(Temporal.PlainDateTime.from(local).toZonedDateTime(timeZone).epochMilliseconds);
  } catch {
    return null;
  }
}

/** An instant as "2027-01-07T10:00" on the wall clock of a zone (what a date-time field takes). */
export function instantToZoned(at: Date, timeZone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone).toPlainDateTime().toString({ smallestUnit: "minute" });
}

/** As a person reads it: "Thu 7 Jan, 10:00". */
export function formatWhen(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
}

export async function getTimeZone(tx: Tx): Promise<string> {
  const [row] = await tx.query<{ timezone: string }>(`select timezone from org_settings limit 1`);
  return row && isTimeZone(row.timezone) ? row.timezone : "UTC";
}

export async function setTimeZone(tx: Tx, orgId: string, timeZone: string): Promise<void> {
  await tx.query(
    `insert into org_settings (org_id, timezone) values ($1, $2)
     on conflict (org_id) do update set timezone = excluded.timezone, updated_at = now()`,
    [orgId, timeZone],
  );
}

export type Who = { orgId: string; userId: string; email: string };
export type ScheduleOutcome = { id: string; replaced: string[] } | "not-approved" | "past" | "too-far";

/**
 * Sets the time an approved post goes out. Only an approved post can be scheduled, and
 * scheduling approves nothing. A post waits for one time: a new time replaces the old one.
 * `replaced` are the workflow runs that were waiting for the old time.
 */
export async function schedulePost(tx: Tx, who: Who, channelId: ChannelId, postId: string, runAt: Date, now: Date): Promise<ScheduleOutcome> {
  if (runAt.getTime() <= now.getTime()) return "past";
  if (runAt.getTime() > now.getTime() + MAX_AHEAD_DAYS * 86_400_000) return "too-far";
  const channel = CHANNELS[channelId];
  // Locks the post, so it cannot be sent or changed while its time is being set.
  const [post] = await tx.query<{ id: string }>(`select id from ${channel.posts} where id = $1 and status = 'approved' for update`, [postId]);
  if (!post) return "not-approved";
  const old = await tx.query<{ workflow_run_id: string | null }>(
    `update scheduled_posts set status = 'cancelled', finished_at = now(), updated_at = now()
      where channel = $1 and post_id = $2 and status = 'scheduled' returning workflow_run_id`,
    [channelId, postId],
  );
  const [row] = await tx.query<{ id: string }>(
    `insert into scheduled_posts (org_id, channel, post_id, run_at, by_user, by_email) values ($1, $2, $3, $4, $5, $6) returning id`,
    [who.orgId, channelId, postId, runAt, who.userId, who.email],
  );
  return { id: row.id, replaced: old.flatMap((o) => (o.workflow_run_id ? [o.workflow_run_id] : [])) };
}

export async function setScheduleRun(tx: Tx, id: string, runId: string): Promise<void> {
  await tx.query(`update scheduled_posts set workflow_run_id = $2, updated_at = now() where id = $1`, [id, runId]);
}

/** Takes a post off the schedule. Returns the workflow runs that were waiting for it. */
export async function cancelSchedule(tx: Tx, channelId: ChannelId, postId: string): Promise<string[]> {
  const rows = await tx.query<{ workflow_run_id: string | null }>(
    `update scheduled_posts set status = 'cancelled', finished_at = now(), updated_at = now()
      where channel = $1 and post_id = $2 and status = 'scheduled' returning workflow_run_id`,
    [channelId, postId],
  );
  return rows.flatMap((r) => (r.workflow_run_id ? [r.workflow_run_id] : []));
}

/**
 * Takes off the schedule every post that is no longer approved (edited, sent by hand,
 * dismissed, moved back to drafts): what goes out on a schedule is what was approved.
 */
export async function dropStaleSchedules(tx: Tx, channelId: ChannelId): Promise<string[]> {
  const channel = CHANNELS[channelId];
  const rows = await tx.query<{ workflow_run_id: string | null }>(
    `update scheduled_posts s set status = 'cancelled', finished_at = now(), updated_at = now()
      where s.channel = $1 and s.status = 'scheduled'
        and not exists (select 1 from ${channel.posts} p where p.id = s.post_id and p.status = 'approved')
      returning workflow_run_id`,
    [channelId],
  );
  return rows.flatMap((r) => (r.workflow_run_id ? [r.workflow_run_id] : []));
}

const REASONS: Record<Exclude<PublishOutcome, "posted" | "unconfirmed"> | "not-configured", string> = {
  "not-configured": "Direct posting is not set up on this Markie.",
  "not-found": "The post was no longer approved at its time.",
  "not-connected": "The account was not connected at its time.",
  expired: "The account’s sign-in had run out. Connect again.",
  "daily-cap": "The day’s limit for posting through Markie was already reached.",
  "rate-limited": "The network’s own limit for posting was reached, and it was still reached when Markie tried once more. Nothing was posted. Post it later, or by hand.",
  rejected: "The network refused the post. The reason is on the post.",
};

export type FireOutcome = "done" | "missed" | "unclear" | "nothing";
/** Rate limited on the first try: the row waits again, once, until the time the network gave. */
export type FireRetry = { retryAt: Date };
/** After a limit lifts, wait this much longer before the one retry. */
const RETRY_SLACK_MS = 60_000;

/**
 * Runs when a scheduled time arrives. The row is claimed first, so a time fires once:
 * a cancelled or replaced row, or a second wake-up, finds nothing to claim and does nothing.
 * The post itself goes through the same once-only publish as "Post now".
 * `publish` is given, so the scheduler never builds a network client itself.
 */
export async function firePost(
  db: Db,
  orgId: string,
  scheduleId: string,
  now: Date,
  publish: (channelId: ChannelId, who: Who, postId: string) => Promise<PublishOutcome | "not-configured">,
  /** When the network says this person's posting may resume. Without it a rate limit is not retried. */
  resumeAt?: (channelId: ChannelId, who: Who) => Promise<Date | null>,
): Promise<FireOutcome | FireRetry> {
  const [row] = await db.withOrg(orgId, (tx) =>
    tx.query<{ channel: ChannelId; post_id: string; by_user: string; by_email: string; late: boolean; attempts: number }>(
      `update scheduled_posts set status = 'running', updated_at = now()
        where id = $1 and status = 'scheduled' and run_at <= $2::timestamptz + interval '1 minute'
        returning channel, post_id, by_user, by_email, attempts, (run_at < $2::timestamptz - make_interval(hours => $3::int)) as late`,
      [scheduleId, now, GRACE_HOURS],
    ),
  );
  if (!row) return "nothing";

  const finish = (status: "done" | "missed" | "unclear", reason: string | null) =>
    db.withOrg(orgId, (tx) =>
      tx.query(`update scheduled_posts set status = $2, reason = $3, finished_at = now(), updated_at = now() where id = $1 and status = 'running'`, [scheduleId, status, reason]),
    );

  if (row.late) {
    await finish("missed", `Markie was not running at the scheduled time, and it is more than ${GRACE_HOURS} hours late. Nothing was posted.`);
    return "missed";
  }
  let outcome: PublishOutcome | "not-configured";
  try {
    outcome = await publish(row.channel, { orgId, userId: row.by_user, email: row.by_email }, row.post_id);
  } catch (err) {
    // Not known whether anything was sent: a person settles it, and it is not tried again.
    await finish("unclear", String((err as Error)?.message ?? "Something went wrong while posting.").slice(0, 300));
    return "unclear";
  }
  if (outcome === "posted") {
    await finish("done", null);
    return "done";
  }
  if (outcome === "unconfirmed") {
    await finish("unclear", "The network did not give a clear answer. Check there, then say which it was on the post.");
    return "unclear";
  }
  if (outcome === "rate-limited" && row.attempts === 0 && resumeAt) {
    // One more try, at the time the network gave, and never a third: a second limit is told to a person.
    const who = { orgId, userId: row.by_user, email: row.by_email };
    const until = await resumeAt(row.channel, who).catch(() => null);
    const retryAt = until ? new Date(until.getTime() + RETRY_SLACK_MS) : null;
    if (retryAt && retryAt.getTime() - now.getTime() <= GRACE_HOURS * 3_600_000) {
      const [again] = await db.withOrg(orgId, (tx) =>
        tx.query<{ id: string }>(
          `update scheduled_posts set status = 'scheduled', run_at = $2, attempts = 1, reason = $3, updated_at = now() where id = $1 and status = 'running' returning id`,
          [scheduleId, retryAt, "The network’s limit for posting was reached at the first time. Trying once more."],
        ),
      );
      if (again) return { retryAt };
    }
  }
  await finish("missed", REASONS[outcome]);
  return "missed";
}

export type ScheduleRow = { id: string; post_id: string; run_at: Date; status: string; reason: string | null; by_email: string };

/** For the posts page: each post's waiting time, or its latest missed one. */
export async function loadSchedules(tx: Tx, channelId: ChannelId, postIds: string[]): Promise<Map<string, ScheduleRow>> {
  if (postIds.length === 0) return new Map();
  const rows = await tx.query<ScheduleRow>(
    `select distinct on (post_id) id, post_id, run_at,
            case when status = 'running' and updated_at < now() - make_interval(mins => $3::int) then 'unclear' else status end as status,
            reason, by_email
       from scheduled_posts
      where channel = $1 and post_id = any($2::uuid[]) and status in ('scheduled', 'running', 'missed', 'unclear')
      order by post_id, created_at desc`,
    [channelId, postIds, STALE_RUNNING_MINUTES],
  );
  return new Map(rows.map((r) => [r.post_id, r]));
}
