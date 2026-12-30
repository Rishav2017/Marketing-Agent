/**
 * Cleaning text that came from Reddit by way of a search result. Ported from
 * Reach Copilot (reach_copilot/platforms/reddit_text.py).
 *
 * It works on patterns, so it cannot find a name that nothing marks as one.
 */

export const USER = "[user]";

const NAME = "[A-Za-z0-9_-]{3,20}";
// "u/name", "/user/name" and links to a profile.
const USERNAME = new RegExp(`(?:(?<![\\w/])/?u/|(?<![\\w/])/user/|(?<=reddit\\.com)/u(?:ser)?/)${NAME}`, "gi");
// How Google shows the title of a page with one comment.
const COMMENTER = new RegExp(`^${NAME}(?= comments on )`, "i");

export function withoutUsernames(line: string): string {
  return line.replace(USERNAME, USER).replace(COMMENTER, USER);
}

/** One line of plain text, without control or invisible characters, cut to `max`. */
export function tidy(text: string, max: number): string {
  return withoutUsernames(
    text
      .normalize("NFC")
      .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ).slice(0, max);
}

/** Google adds the community to a thread's title: "Best AI tool : r/reactnative". For display, where the community has its own chip. */
export function withoutCommunity(title: string): string {
  return title.replace(/\s*[:|-]\s*r\/\w+\s*$/i, "").trim() || title;
}
