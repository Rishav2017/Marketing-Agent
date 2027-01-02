import { postLength, type Channel } from "./channel";
import type { PostSource } from "./draft";

const HYPE = ["revolutionary", "game-changing", "game changing", "supercharge", "unlock", "cutting-edge", "world-class"];

/** The text a figure in a post has to appear in to count as the organisation's own. */
export const sourceText = (source: PostSource) =>
  [source.product.name, source.product.description, source.product.audience, source.positioning ?? "", ...source.articles.flatMap((a) => [a.topic, a.keyword])].join("\n").toLowerCase();

/** Figures in a text that the organisation never gave: how a made-up statistic would get out. */
export function unknownFigures(body: string, known: string): Set<string> {
  const figures = new Set<string>();
  for (const [match] of body.matchAll(/\$?\d[\d,.]*\s?(?:%|percent\b|x\b|k\b|m\b|million\b|billion\b|\+)?/gi)) {
    const figure = match.trim().replace(/[.,]$/, "");
    const value = Number(figure.replace(/[^\d.]/g, ""));
    // Small plain numbers ("3 steps") are not claims. A year is not either.
    const plain = /^\d+$/.test(figure);
    if (plain && (value <= 10 || (value >= 1990 && value <= 2100))) continue;
    if (!known.includes(figure.toLowerCase())) figures.add(figure);
  }
  return figures;
}
export const HYPE_WORDS = HYPE;

/**
 * Things a person should look at before posting, found by rules, not by a model.
 * A figure the organisation never gave is the one that matters most: it is how a
 * made-up statistic would get out.
 */
export function checkPost(channel: Channel, body: string, source: PostSource): string[] {
  const found: string[] = [];
  const known = sourceText(source);

  const length = postLength(channel, body);
  if (length > channel.maxChars) found.push(`Longer than ${channel.name} allows (${length} of ${channel.maxChars} characters).`);
  if (body.trim().length < (channel.minDraftChars ?? 80)) found.push("Very short for a post.");

  const figures = unknownFigures(body, known);
  if (figures.size) {
    found.push(`Contains ${figures.size === 1 ? "a figure" : "figures"} not found in your product profile: ${[...figures].slice(0, 4).join(", ")}. Check ${figures.size === 1 ? "it" : "them"} before posting.`);
  }

  if (channel.extraChecks) found.push(...channel.extraChecks(body));
  else if (/https?:\/\/|www\.\S/i.test(body)) found.push("Contains a link. Check it is yours and correct.");
  const hashtags = body.match(/(^|\s)#\w+/g)?.length ?? 0;
  if (hashtags > 3) found.push(`${hashtags} hashtags. Three or fewer reads better.`);
  const hype = HYPE.filter((word) => body.toLowerCase().includes(word));
  if (hype.length) found.push(`Uses words your voice guide avoids: ${hype.join(", ")}.`);
  return found;
}
