/**
 * What the app remembers, in the storage Reddit gives each subreddit. It never holds what
 * people wrote or who they are, only the ids of posts and comments, for 30 days.
 */
import { redis } from "@devvit/web/server";
import type { Answers } from "./answers";
import type { NoMatch } from "./matching";

const KEEP_DAYS = 30;
const MAX_ENTRIES = 500;
const DAY = 24 * 60 * 60;

export type Reason = NoMatch | "hourly_limit" | "thread_limit" | "could_not_post";

export interface Entry {
  /** The post or comment that asked. */
  id: string;
  postId: string;
  at: number;
  /** The answer that was posted. Without one, the question waits for a moderator. */
  answered?: { faqId: string; score: number; replyId: string };
  waiting?: Reason;
}

const entryKey = (id: string) => `entry:${id}`;
const inDays = (days: number) => new Date(Date.now() + days * DAY * 1000);

export async function isOn(): Promise<boolean> {
  return (await redis.get("on")) === "yes";
}

/** A new installation is off until a moderator starts it. */
export async function turn(on: boolean): Promise<void> {
  await redis.set("on", on ? "yes" : "no");
}

export async function getAnswers(): Promise<Answers | undefined> {
  const saved = await redis.get("answers");
  return saved ? (JSON.parse(saved) as Answers) : undefined;
}

export async function saveAnswers(answers: Answers): Promise<void> {
  await redis.set("answers", JSON.stringify(answers));
}

/** Holds pasted answers until the same moderator has read and accepted them. */
export async function holdForReading(moderatorId: string, answers: Answers): Promise<void> {
  await redis.set(`reading:${moderatorId}`, JSON.stringify(answers), {
    expiration: new Date(Date.now() + 30 * 60 * 1000),
  });
}

export async function takeHeld(moderatorId: string): Promise<Answers | undefined> {
  const held = await redis.get(`reading:${moderatorId}`);
  await redis.del(`reading:${moderatorId}`);
  return held ? (JSON.parse(held) as Answers) : undefined;
}

/** True only the first time. Reddit can report one post more than once. */
export async function isFirstTime(id: string): Promise<boolean> {
  return (await count(`seen:${id}`, KEEP_DAYS * DAY)) === 1;
}

/** Counts this answer. False if it would be one too many this hour. */
export async function underHourlyLimit(limit: number): Promise<boolean> {
  const hour = Math.floor(Date.now() / 3_600_000);
  return (await count(`hour:${hour}`, 2 * 60 * 60)) <= limit;
}

export async function underThreadLimit(postId: string, limit: number): Promise<boolean> {
  return (await count(`thread:${postId}`, DAY)) <= limit;
}

async function count(key: string, seconds: number): Promise<number> {
  const value = await redis.incrBy(key, 1);
  if (value === 1) await redis.expire(key, seconds);
  return value;
}

export async function addToLog(entry: Entry): Promise<void> {
  await redis.set(entryKey(entry.id), JSON.stringify(entry), { expiration: inDays(KEEP_DAYS) });
  await redis.zAdd("log", { member: entry.id, score: entry.at });
  await redis.zRemRangeByScore("log", 0, Date.now() - KEEP_DAYS * DAY * 1000);
  await redis.zRemRangeByRank("log", 0, -MAX_ENTRIES - 1);
}

/** Newest first. */
export async function readLog(): Promise<Entry[]> {
  const ids = await redis.zRange("log", 0, -1, { by: "rank" });
  if (!ids.length) return [];
  const saved = await redis.mGet(ids.map(({ member }) => entryKey(member)));
  return saved
    .filter((text) => text !== null && text !== "")
    .map((text) => JSON.parse(text!) as Entry)
    .reverse();
}

/** Forgets a deleted post with its comments, or one comment. */
export async function forget(id: string): Promise<void> {
  const gone = (await readLog()).filter((entry) => entry.id === id || entry.postId === id);
  const ids = gone.map((entry) => entry.id);
  if (!ids.length) return;
  await redis.del(...ids.map(entryKey));
  await redis.zRem("log", ids);
}
