import { TOPICS, type Policy, type Statement, type Topic } from "../policy-api";

export interface TopicProblem {
  /** Missing when a problem is about several topics. */
  topic?: Topic;
  message: string;
}

function isFilled(text: string) {
  return text.trim() !== "";
}

function tidyStatements(statements: readonly Statement[]) {
  return statements
    .map(({ text, quote }) => ({ text: text.trim(), quote: quote.trim() }))
    .filter(({ text, quote }) => text || quote);
}

/** Leaves out rows that were added but never filled in, and spaces around the texts. */
export function tidy(policy: Policy): Policy {
  function quoted<Part extends { quotes: string[] }>(part: Part): Part {
    return { ...part, quotes: part.quotes.map((quote) => quote.trim()).filter(isFilled) };
  }
  return {
    strictness: quoted(policy.strictness),
    outcome: quoted(policy.outcome),
    mention_conditions: tidyStatements(policy.mention_conditions),
    self_promotion_limits: tidyStatements(policy.self_promotion_limits),
    promotional_thread:
      tidyStatements(policy.promotional_thread ? [policy.promotional_thread] : [])[0] ?? null,
    ai_content: quoted(policy.ai_content),
    disclosure: quoted(policy.disclosure),
    disclosure_details: tidyStatements(policy.disclosure_details),
    links: quoted(policy.links),
    link_conditions: tidyStatements(policy.link_conditions),
    min_account_age_days: quoted(policy.min_account_age_days),
    min_karma: quoted(policy.min_karma),
  };
}

/** Only what the server would answer in technical words. It checks everything else. */
export function findGaps(policy: Policy): TopicProblem[] {
  return TOPICS.flatMap((topic): TopicProblem[] => {
    const part = policy[topic];
    if (part === null) return [];
    if ("status" in part) {
      return part.status === "stated" && !part.value
        ? [{ topic, message: "Enter a number of at least 1." }]
        : [];
    }
    if ("quotes" in part) return [];
    const statements = Array.isArray(part) ? part : [part];
    return statements.some(({ text, quote }) => !text || !quote)
      ? [{ topic, message: "Write both the text and the rule text it comes from." }]
      : [];
  });
}
