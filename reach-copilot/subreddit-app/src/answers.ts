/** The file of approved answers that a moderator copies from Reach Copilot. */

export interface Faq {
  id: string;
  question: string;
  /** Other ways to ask the same thing. */
  phrasings: string[];
  answer: string;
}

export interface Answers {
  subreddit: string;
  /** The company that every reply names. */
  operator: string;
  faqs: Faq[];
}

const FORMAT = "reach-approved-answers/1";
const MAX_FAQS = 50;
const MAX_PHRASINGS = 10;
const MAX_QUESTION = 300;
const MAX_ANSWER = 2000;

// Reddit allows apps to send people elsewhere only with its permission.
const LINK = /:\/\/|\bwww\.|\]\(/i;
// Naming a person sends them a notification.
const USERNAME = /(?<![\w/])\/?u\/[\w-]+/i;

/** A reason the moderator can act on. */
export class BadAnswers extends Error {}

export function readAnswers(text: string, subreddit: string): Answers {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BadAnswers("This is not the whole text. Copy it again from Reach Copilot.");
  }
  if (!isObject(data) || data.format !== FORMAT) {
    throw new BadAnswers("This is not a text for this app. Copy it from Reach Copilot.");
  }
  if (typeof data.subreddit !== "string" || data.subreddit.toLowerCase() !== subreddit.toLowerCase()) {
    throw new BadAnswers("These answers are for another subreddit.");
  }
  const operator = readText(data.operator, 300, "company name");
  if (!Array.isArray(data.faqs) || data.faqs.length < 1 || data.faqs.length > MAX_FAQS) {
    throw new BadAnswers(`There must be 1 to ${MAX_FAQS} questions.`);
  }
  const faqs = data.faqs.map(readFaq);
  if (new Set(faqs.map(({ id }) => id)).size < faqs.length) {
    throw new BadAnswers("A question is in the text twice.");
  }
  return { subreddit, operator, faqs };
}

function readFaq(value: unknown): Faq {
  if (!isObject(value)) throw new BadAnswers("A question is not complete.");
  const { phrasings } = value;
  if (!Array.isArray(phrasings) || phrasings.length > MAX_PHRASINGS) {
    throw new BadAnswers("A question is not complete.");
  }
  const answer = readText(value.answer, MAX_ANSWER, "answer");
  if (LINK.test(answer)) throw new BadAnswers("Answers may not contain links.");
  if (USERNAME.test(answer)) throw new BadAnswers("Answers may not name a user.");
  return {
    id: readText(value.id, 50, "question number"),
    question: readText(value.question, MAX_QUESTION, "question"),
    phrasings: phrasings.map((text) => readText(text, MAX_QUESTION, "question")),
    answer,
  };
}

function readText(value: unknown, longest: number, name: string): string {
  // Counted like the server does: by character, not by JavaScript's half characters.
  if (typeof value !== "string" || !value.trim() || [...value].length > longest) {
    throw new BadAnswers(`One ${name} is missing or too long.`);
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
