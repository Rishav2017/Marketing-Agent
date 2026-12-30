/** The controls. Every one checks again that a moderator of this subreddit is asking. */
import { context, reddit } from "@devvit/web/server";
import type { UiResponse } from "@devvit/web/shared";
import { BadAnswers, readAnswers, type Answers } from "./answers";
import {
  getAnswers,
  holdForReading,
  isOn,
  readLog,
  saveAnswers,
  takeHeld,
  turn,
  type Entry,
  type Reason,
} from "./store";

const SHOWN = 25;

const REASONS: Record<Reason, string> = {
  no_close_match: "no approved question is close enough",
  several_topics: "it asks several things",
  too_similar: "two approved questions fit equally well",
  hourly_limit: "the hourly limit was reached",
  thread_limit: "it already answered three times in this thread",
  could_not_post: "the answer could not be posted",
};

/** Any moderator can pause. Changing what it says needs the right to change settings. */
async function allowed(right: "any" | "settings"): Promise<boolean> {
  if (!context.userId) return false;
  const user = await reddit.getUserById(context.userId);
  const rights = (await user?.getModPermissionsForSubreddit(context.subredditName)) ?? [];
  return right === "any" ? rights.length > 0 : rights.includes("all") || rights.includes("config");
}

const REFUSED: UiResponse = { showToast: "Your moderator rights do not allow this." };

export async function pause(): Promise<UiResponse> {
  if (!(await allowed("any"))) return REFUSED;
  await turn(false);
  return { showToast: { text: "Paused. The app posts nothing now.", appearance: "success" } };
}

export async function start(): Promise<UiResponse> {
  if (!(await allowed("settings"))) return REFUSED;
  if (!(await getAnswers())) return { showToast: "Load the approved answers first." };
  await turn(true);
  return { showToast: { text: "The app now answers questions.", appearance: "success" } };
}

export async function askForAnswers(problem?: string): Promise<UiResponse> {
  if (!(await allowed("settings"))) return REFUSED;
  return {
    showForm: {
      name: "loadAnswers",
      form: {
        title: "Load approved answers",
        description: problem ?? "They replace the ones the app has now.",
        acceptLabel: "Next",
        fields: [
          {
            type: "paragraph",
            name: "text",
            label: "The text copied from Reach Copilot",
            required: true,
          },
        ],
      },
    },
  };
}

export async function checkAnswers(text: unknown): Promise<UiResponse> {
  if (!(await allowed("settings"))) return REFUSED;
  let answers: Answers;
  try {
    answers = readAnswers(typeof text === "string" ? text : "", context.subredditName);
  } catch (error) {
    if (error instanceof BadAnswers) return askForAnswers(error.message);
    throw error;
  }
  await holdForReading(context.userId!, answers);
  return {
    showForm: {
      name: "acceptAnswers",
      form: {
        title: "Read every answer",
        description: `The app will post these words, in the name of ${answers.operator}.`,
        acceptLabel: "Use these answers",
        fields: [
          {
            type: "paragraph",
            name: "preview",
            label: `${answers.faqs.length} answers. Changes made here are ignored.`,
            defaultValue: answers.faqs
              .map((faq) => `${[faq.question, ...faq.phrasings].join("\n")}\n\n${faq.answer}`)
              .join("\n\n==========\n\n"),
          },
          {
            type: "boolean",
            name: "read",
            label: "I have read them, and the app may post them here",
            defaultValue: false,
          },
        ],
      },
    },
  };
}

export async function acceptAnswers(read: unknown): Promise<UiResponse> {
  if (!(await allowed("settings"))) return REFUSED;
  if (read !== true) return { showToast: "Nothing changed. Tick the box after reading them." };
  const answers = await takeHeld(context.userId!);
  if (!answers) return { showToast: "That took too long. Load the answers again." };
  await saveAnswers(answers);
  const next = (await isOn()) ? "The app uses them now." : "Choose “start answering” to begin.";
  return { showToast: { text: `Saved. ${next}`, appearance: "success" } };
}

export async function showLog(): Promise<UiResponse> {
  if (!(await allowed("any"))) return REFUSED;
  const [entries, answers, on] = await Promise.all([readLog(), getAnswers(), isOn()]);
  const waiting = entries.filter((entry) => entry.waiting);
  const answered = entries.filter((entry) => entry.answered);
  const question = (entry: Entry) =>
    answers?.faqs.find((faq) => faq.id === entry.answered?.faqId)?.question ??
    "an answer that is no longer loaded";
  return {
    showForm: {
      name: "log",
      form: {
        title: "FAQ app log",
        description:
          `The app is ${on ? "on" : "paused"} and has ${answers?.faqs.length ?? 0} answers.` +
          ` It keeps this list for 30 days. The newest ${SHOWN} of each kind are shown.`,
        acceptLabel: "Done",
        fields: [
          {
            type: "paragraph",
            name: "waiting",
            label: `Left to you: ${waiting.length}`,
            defaultValue: lines(waiting, (entry) => REASONS[entry.waiting!]),
          },
          {
            type: "paragraph",
            name: "answered",
            label: `Answered: ${answered.length}`,
            defaultValue: lines(answered, (entry) => `${entry.answered!.score}%: ${question(entry)}`),
          },
        ],
      },
    },
  };
}

function lines(entries: Entry[], describe: (entry: Entry) => string): string {
  if (!entries.length) return "None";
  return entries
    .slice(0, SHOWN)
    .map((entry) => {
      const time = new Date(entry.at).toISOString().slice(0, 16).replace("T", " ");
      return `${time} UTC, ${describe(entry)}\n${address(entry)}`;
    })
    .join("\n\n");
}

function address({ id, postId }: Entry): string {
  const thread = `https://www.reddit.com/comments/${postId.slice(3)}/`;
  return id === postId ? thread : `${thread}_/${id.slice(3)}/`;
}
