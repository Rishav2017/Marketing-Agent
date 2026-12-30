import { FACEBOOK_SUBJECT } from "../budget";
import type { Channel } from "../social/channel";
import { RULES, systemPrompt } from "../social/draft";

export const FACEBOOK_TONES = ["warm", "playful", "clear"] as const;

// Raise this with every change to the instructions or to what is sent.
export const FACEBOOK_PROMPT_VERSION = 1;

export const FACEBOOK: Channel = {
  id: "facebook",
  name: "Facebook",
  batches: "facebook_batches",
  posts: "facebook_posts",
  subject: FACEBOOK_SUBJECT,
  // Markie's own limit. Facebook accepts far longer, but nobody reads it.
  maxChars: 5000,
  tones: FACEBOOK_TONES,
  toneLabels: { warm: "Warm", playful: "Playful", clear: "Clear" },
  toneGuide: {
    warm: "Friendly and human, like a small business talking to its regulars. One thought, said kindly, and a question or an invitation at the end.",
    playful: "Light and a little fun. A small joke or a surprising opening is welcome, never at the reader's expense. Still says one useful thing.",
    clear: "Plain and to the point. What it is, why it matters to the reader, stop. No story.",
  },
  defaultTone: "warm",
  system: systemPrompt({
    node: "facebook",
    name: "Facebook",
    poster: "to be posted on the company's Facebook Page in the company's name",
    rules: [
      RULES.supported,
      `- Write as the company ("we"), never as one named person.`,
      RULES.customers,
      RULES.useful,
      RULES.plain,
      RULES.paragraphs,
      `- At most 2 hashtags, at the end, or none. No links. At most two emojis, and none if the voice guide says so.`,
      `- Between 150 and 700 characters: shorter than a LinkedIn post, easy to read on a phone.`,
    ],
  }),
  linkHosts: ["facebook.com", "fb.com"],
  capBy: "org",
};
