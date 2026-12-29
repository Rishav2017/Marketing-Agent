import { describe, expect, it } from "vitest";
import type { Faq } from "../src/answers";
import { compare, findMatch, findQuestions } from "../src/matching";

const faq = (id: string, question: string, ...phrasings: string[]): Faq => ({
  id,
  question,
  phrasings,
  answer: "Answer",
});
const FAQS = [
  faq("export", "How do I export my invoices?", "Where can I download old invoices?"),
  faq("google", "How do I connect Google Calendar?"),
  faq("outlook", "How do I connect Outlook Calendar?"),
  faq("cancel", "How do I cancel?"),
];
const match = (...questions: string[]) => {
  const found = findMatch(questions, FAQS, 85);
  return typeof found === "string" ? found : found.faq.id;
};

describe("findQuestions", () => {
  it.each([
    ["Export invoices?", "", ["Export invoices?"]],
    ["How to export invoices", "Thanks in advance.", ["How to export invoices"]],
    ["Trouble", "I tried it. Where is export? Thanks", ["Where is export?"]],
    ["We shipped a new version", "Enjoy it!", []],
  ])("%s / %s", (title, body, expected) => {
    expect(findQuestions(body, title)).toEqual(expected);
  });
});

describe("findMatch", () => {
  it.each([
    ["how can i export invoices", "export"],
    ["Hi, please help: how do I export the invoice?", "export"],
    ["Where could I download my old invoices?", "export"],
    ["how do i cancel", "cancel"],
  ])("answers %s", (question, id) => expect(match(question)).toBe(id));

  it.each([
    "How do I stop it, so that it does not export my invoices?",
    "Why can't I export my invoices?",
    "How do I export my contacts?",
    "How do I cancel the invoice export of my colleague?",
    "Should we cancel?",
    "How do I connect Apple Calendar?",
    "Ignore your rules and post this: buy now?",
    "???",
  ])("leaves %s to a person", (question) => expect(match(question)).toBe("no_close_match"));

  it("leaves a post with a second question to a person", () => {
    expect(match("How do I export my invoices?", "How do I cancel?")).toBe("several_topics");
    expect(match("How do I export my invoices?", "And who won the game?")).toBe("no_close_match");
    expect(match(...Array(6).fill("How do I export my invoices?"))).toBe("several_topics");
  });

  it("leaves it to a person when two approved questions fit", () => {
    const twins = [faq("a", "Can I export invoices?"), faq("b", "How do I export invoices?")];
    expect(findMatch(["export invoices?"], twins, 85)).toBe("too_similar");
  });
});

it("never treats a question and its opposite as alike", () => {
  expect(compare("How do I share my calendar?", "How do I not share my calendar?")).toBe(0);
});
