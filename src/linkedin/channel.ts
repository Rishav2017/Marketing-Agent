import { LINKEDIN_SUBJECT } from "../budget";
import type { Channel } from "../social/channel";
import { RULES, systemPrompt } from "../social/draft";

export const TONES = ["thought_leader", "conversational", "direct"] as const;
export type Tone = (typeof TONES)[number];
export const TONE_LABELS: Record<Tone, string> = { thought_leader: "Thought leader", conversational: "Conversational", direct: "Direct" };

/** LinkedIn's own limit for a post. */
export const MAX_POST_CHARS = 3000;

// Raise this with every change to the instructions or to what is sent.
export const LINKEDIN_PROMPT_VERSION = 3;

export const LINKEDIN: Channel = {
  id: "linkedin",
  name: "LinkedIn",
  batches: "linkedin_batches",
  posts: "linkedin_posts",
  subject: LINKEDIN_SUBJECT,
  maxChars: MAX_POST_CHARS,
  tones: TONES,
  toneLabels: TONE_LABELS,
  toneGuide: {
    thought_leader: "An opinion with a reason behind it. Open with a clear point of view, back it with what the product's makers would know from experience, end with a takeaway.",
    conversational: "Like telling a colleague. First person, relaxed, one small story or observation, a question to the reader at the end.",
    direct: "Short and practical. State the problem, give the steps or the answer, stop. No story.",
  } satisfies Record<Tone, string>,
  defaultTone: "thought_leader",
  system: systemPrompt({
    node: "linkedin",
    name: "LinkedIn",
    poster: "to be posted by a person who works there",
    rules: [
      RULES.supported,
      `- Do not claim the writer's personal history ("after 10 years in...") unless it is given.`,
      RULES.customers,
      RULES.useful,
      RULES.plain,
      RULES.paragraphs,
      `- At most 3 hashtags, at the end, or none. No links. No emojis unless the voice guide asks.`,
      `- Between 400 and 1300 characters.`,
    ],
  }),
  linkHosts: ["linkedin.com"],
  capBy: "user",
};
