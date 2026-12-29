/**
 * Decides whether a question is one of the approved ones. Plain word comparison, no AI: the
 * same question always gets the same result, and nobody's words leave Reddit.
 *
 * When in doubt there is no match, because a wrong answer is worse than none.
 */
import type { Faq } from "./answers";

export interface Match {
  faq: Faq;
  /** 0 to 100. */
  score: number;
}

export type NoMatch = "no_close_match" | "several_topics" | "too_similar";

const MAX_QUESTIONS = 5;
/** With another question this close behind, it is unclear which one was meant. */
const CLEAR_LEAD = 10;

const FILLER = new Set(
  `a an the i im ive me my we our you your it its this that these those is are am be been was were
  do does did can could will would should may might have has had to of for on in at by with and or
  if so there any some please hi hello hey thanks thank anyone somebody someone know help just get
  how what which u r`.split(/\s+/),
);
const NEGATIONS = new Set(["not", "no", "never", "without"]);
const STARTS_A_QUESTION =
  /^(how|what|why|when|where|who|which|can|could|does|do|did|is|are|should|will|would|has|have)\b/i;

/** The questions in a text. A title may leave out its question mark. */
export function findQuestions(body: string, title = ""): string[] {
  const asked = body.match(/[^.!?\n]+\?/g) ?? [];
  const isQuestion = title.includes("?") || STARTS_A_QUESTION.test(title.trim());
  return [...(isQuestion ? [title] : []), ...asked].map((text) => text.trim());
}

/** All of the questions must match the same approved one, or part of them would go unanswered. */
export function findMatch(questions: string[], faqs: Faq[], minimum: number): Match | NoMatch {
  if (questions.length > MAX_QUESTIONS) return "several_topics";
  const matches: Match[] = [];
  for (const question of questions) {
    const match = matchOne(question, faqs, minimum);
    if (typeof match === "string") return match;
    matches.push(match);
  }
  const weakest = matches.sort((a, b) => a.score - b.score)[0];
  if (!weakest) return "no_close_match";
  return matches.every(({ faq }) => faq.id === weakest.faq.id) ? weakest : "several_topics";
}

function matchOne(question: string, faqs: Faq[], minimum: number): Match | NoMatch {
  const [best, second] = faqs
    .map((faq) => ({
      faq,
      score: Math.max(...[faq.question, ...faq.phrasings].map((known) => compare(question, known))),
    }))
    .sort((a, b) => b.score - a.score);
  if (!best || best.score < minimum) return "no_close_match";
  if (second && best.score - second.score < CLEAR_LEAD) return "too_similar";
  return best;
}

/** How much two questions are alike, from 0 to 100. */
export function compare(first: string, second: string): number {
  const a = words(first);
  const b = words(second);
  if (a.join(" ") === b.join(" ")) return a.length ? 100 : 0;
  // "How do I" and "how do I not" share nearly every word and mean the opposite.
  if (isNegative(a) !== isNegative(b)) return 0;
  const topicA = topic(a);
  const topicB = topic(b);
  const shared = [...topicA].filter((word) => topicB.has(word)).length;
  // One word in common, such as "account", says too little.
  if (shared < 2) return 0;
  return Math.floor((200 * shared) / (topicA.size + topicB.size));
}

function words(text: string): string[] {
  const plain = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/can't|cannot/g, "can not")
    .replace(/won't/g, "will not")
    .replace(/n't\b/g, " not")
    .replace(/'/g, "");
  return plain.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function isNegative(all: string[]): boolean {
  return all.some((word) => NEGATIONS.has(word));
}

function topic(all: string[]): Set<string> {
  const rest = all.filter((word) => !FILLER.has(word) && !NEGATIONS.has(word));
  return new Set(rest.map((word) => (/[^s]s$/.test(word) && word.length > 3 ? word.slice(0, -1) : word)));
}
