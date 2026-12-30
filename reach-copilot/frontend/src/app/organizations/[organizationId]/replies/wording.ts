import type { DraftKind, ReplyState, Revision, VerificationOutcome } from "./reply-api";

type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export const STATE_WORDS: Record<ReplyState, { label: string; tone: Tone }> = {
  discovered: { label: "Discovered", tone: "neutral" },
  analyzed: { label: "Analyzed", tone: "neutral" },
  drafted: { label: "Drafted", tone: "neutral" },
  verified: { label: "Verified", tone: "accent" },
  pending_approval: { label: "Pending approval", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  published: { label: "Published", tone: "success" },
  tracked: { label: "Tracked", tone: "success" },
};

export const KIND_WORDS: Record<DraftKind, { label: string; description: string }> = {
  answer: { label: "Direct answer", description: "Goes straight to what to do and why." },
  comparison: { label: "Comparison", description: "Weighs the realistic choices." },
  own: { label: "Your own", description: "Started by a person." },
};

export const OUTCOME_WORDS: Record<
  VerificationOutcome,
  { label: string; tone: Tone; meaning: string }
> = {
  pass: { label: "Passed", tone: "success", meaning: "No problem was found." },
  needs_revision: {
    label: "Needs revision",
    tone: "warning",
    meaning: "Look at each point below before anyone approves this.",
  },
  not_checked: {
    label: "Could not be checked",
    tone: "warning",
    meaning: "It cannot be approved until the check has finished.",
  },
  blocked: {
    label: "Blocked",
    tone: "danger",
    meaning: "It cannot be approved until the blocking problems are fixed.",
  },
};

/** The names in replies/checks/results.py and replies/verification.py. */
const CHECK_WORDS: Record<string, string> = {
  word_count: "Length",
  plain_text: "Plain text",
  links: "Links",
  product_mentions: "Product mentions",
  disclosure: "Disclosure",
  independence: "Honesty about who you are",
  experience_slot: "Your own experience",
  similarity: "Similar to an earlier reply",
  marketing: "Sounds like marketing",
  policy: "Subreddit rules",
  grounding: "Claim without a source",
  accuracy: "Accuracy",
  relevance: "Answers the question",
  spam: "Looks like spam",
  instructions: "Speaks to an AI",
  ai_check: "The AI check",
};

export function checkWords(check: string) {
  return CHECK_WORDS[check] ?? "Another check";
}

export const CHANGE_WORDS: Record<Revision["change"], string> = {
  drafted: "Drafted by AI",
  regenerated: "Rewritten by AI",
  shortened: "Shortened by AI",
  expanded: "Expanded by AI",
  tone_changed: "Tone changed by AI",
  written: "Written by hand",
  edited: "Edited",
  experience_added: "Experience added",
};

/** The steps that the jobs in replies/jobs.py report. */
export function stepWords(step: string | null, done: number | null, total: number | null) {
  switch (step) {
    case "reading_knowledge":
      return "Looking through your knowledge base";
    case "researching":
      return "Reading the thread and working out what helps";
    case "research_done":
      return "The research is done";
    case "writing_drafts":
      return "Writing";
    case "verifying":
      return total && total > 1 && done !== null && done < total
        ? `Checking draft ${done + 1} of ${total}`
        : "Checking the result";
    default:
      return "Waiting to start";
  }
}

/** The names in scoring/assessment.py, such as "looking_to_buy". */
export function intentWords(intent: string) {
  const words = intent.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
