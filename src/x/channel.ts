import { X_SUBJECT } from "../budget";
import type { Channel } from "../social/channel";
import { RULES, systemPrompt } from "../social/draft";
import { X_LINK, X_MAX, xLength } from "./count";

export const X_TONES = ["punchy", "insightful", "casual"] as const;

// Raise this with every change to the instructions or to what is sent.
export const X_PROMPT_VERSION = 2;

export const X: Channel = {
  id: "x",
  name: "X",
  batches: "x_batches",
  posts: "x_posts",
  subject: X_SUBJECT,
  maxChars: X_MAX,
  // X counts a link as 23 and an emoji as 2, so the count is X's own, not the number of characters.
  length: xLength,
  // The fewest characters a draft may have: a post on X can be one good sentence.
  minDraftChars: 20,
  tones: X_TONES,
  toneLabels: { punchy: "Punchy", insightful: "Insightful", casual: "Casual" },
  toneGuide: {
    punchy: "One sharp claim or observation, said in as few words as it takes. A strong first line. No warm-up.",
    insightful: "A small lesson from building the product: what was learned and why it matters. Two or three short lines.",
    casual: "Like a founder posting between meetings. Relaxed, first person plural, a little dry humour is welcome.",
  },
  defaultTone: "punchy",
  system: systemPrompt({
    node: "x",
    name: "X",
    poster: "to be posted on X (Twitter) from the company's account",
    rules: [
      RULES.supported,
      RULES.customers,
      RULES.useful,
      RULES.plain,
      `- One post, not a thread. At most 260 characters, counting every character. Line breaks are fine; no markdown.`,
      `- No links. No hashtags, or one at the end when it is the plain name of the topic. No emojis unless the voice guide asks.`,
      `- Do not address or mention other accounts (no "@name").`,
    ],
  }),
  linkHosts: ["x.com", "twitter.com"],
  capBy: "user",
  extraChecks(body) {
    const found: string[] = [];
    // X charges far more for a post that contains a link (X API pricing page).
    if (body.match(X_LINK)) found.push("Contains a link. X charges more to publish a post with a link, and counts any link as 23 characters.");
    if (/(^|\s)@\w+/.test(body)) found.push("Mentions another account. Make sure that is welcome: unasked mentions read as spam.");
    return found;
  },
};
