/** Answers a question with approved words, or leaves it to a moderator. */
import { context, reddit, settings } from "@devvit/web/server";
import type { T1, T3 } from "@devvit/web/shared";
import type { Answers, Faq } from "./answers";
import { findMatch, findQuestions } from "./matching";
import {
  addToLog,
  getAnswers,
  isFirstTime,
  isOn,
  underHourlyLimit,
  underThreadLimit,
  type Entry,
  type Reason,
} from "./store";

const PER_THREAD_AND_DAY = 3;
/** A short comment that names the app is a question even without a question mark. */
const SHORT = 300;

/** The limits of the two settings, also used to check what a moderator enters. */
export const MINIMUM_MATCH = { lowest: 70, highest: 100, usual: 85 };
export const REPLIES_PER_HOUR = { lowest: 1, highest: 20, usual: 5 };

interface Asked {
  id: T1 | T3;
  postId: T3;
  subredditId: string;
  authorName: string;
  questions: string[];
}

export async function onPost(post: {
  id: string;
  title: string;
  selftext: string;
  subredditId: string;
  authorName: string;
}): Promise<void> {
  const id = post.id as T3;
  await answer({ ...post, id, postId: id, questions: findQuestions(post.selftext, post.title) });
}

/** Comments are left alone unless they call the app by its name, as in "u/name". */
export async function onComment(comment: {
  id: string;
  postId: string;
  body: string;
  subredditId: string;
  authorName: string;
}): Promise<void> {
  const name = new RegExp(`(?<![\\w/])/?u/${context.appSlug}(?![\\w-])`, "gi");
  const text = comment.body.replace(name, " ").trim();
  if (text === comment.body.trim()) return;
  const questions = findQuestions(text);
  if (!questions.length && text && text.length <= SHORT) questions.push(text);
  await answer({ ...comment, id: comment.id as T1, postId: comment.postId as T3, questions });
}

async function answer(asked: Asked): Promise<void> {
  // Never outside the subreddit it is installed in, and never to itself.
  if (asked.subredditId !== context.subredditId) return;
  if (asked.authorName.toLowerCase() === context.appSlug.toLowerCase()) return;
  if (!asked.questions.length || !(await isOn())) return;
  const answers = await getAnswers();
  if (!answers || !(await isFirstTime(asked.id))) return;

  const match = findMatch(
    asked.questions,
    answers.faqs,
    await numberSetting("minimumMatch", MINIMUM_MATCH),
  );
  if (typeof match === "string") return leaveToModerator(asked, match);
  if (!(await underThreadLimit(asked.postId, PER_THREAD_AND_DAY))) {
    return leaveToModerator(asked, "thread_limit");
  }
  if (!(await underHourlyLimit(await numberSetting("repliesPerHour", REPLIES_PER_HOUR)))) {
    return leaveToModerator(asked, "hourly_limit");
  }
  // Someone may have paused it in the meantime.
  if (!(await isOn())) return;

  let replyId: string;
  try {
    const reply = await reddit.submitComment({
      id: asked.id,
      text: replyText(match.faq, answers),
      runAs: "APP",
    });
    replyId = reply.id;
  } catch (error) {
    console.error("Could not post an answer", error instanceof Error ? error.name : "");
    return leaveToModerator(asked, "could_not_post");
  }
  await log(asked, { answered: { faqId: match.faq.id, score: match.score, replyId } });
}

/** The approved answer word for word. Below it, always who is speaking. */
export function replyText(faq: Faq, { operator }: Answers): string {
  return [
    faq.answer,
    "---",
    `*I am an app, not a person, and ${escape(operator)} runs me here. Their team wrote and` +
      ` approved this answer beforehand for the question: ${escape(faq.question)}*`,
    "*Wrong or no help? Report this comment and a moderator will see it.*",
  ].join("\n\n");
}

function escape(text: string): string {
  return text.replace(/[\\`*_[\]()~^<>#|!]/g, "\\$&");
}

function leaveToModerator(asked: Asked, waiting: Reason): Promise<void> {
  return log(asked, { waiting });
}

function log({ id, postId }: Asked, result: Pick<Entry, "answered" | "waiting">): Promise<void> {
  return addToLog({ id, postId, at: Date.now(), ...result });
}

async function numberSetting(name: string, range: typeof MINIMUM_MATCH): Promise<number> {
  const value = await settings.get<number>(name);
  return isAllowed(value, range) ? value : range.usual;
}

export function isAllowed(value: unknown, range: typeof MINIMUM_MATCH): value is number {
  return Number.isInteger(value) && Number(value) >= range.lowest && Number(value) <= range.highest;
}
