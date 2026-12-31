import type { Subject } from "../budget";

export type ChannelId = "linkedin" | "facebook" | "x";

/**
 * A network Markie writes posts for. Everything that differs between networks is here;
 * drafting, checks, review and the once-only posting are shared (the files next to this one).
 * Table names come only from these constants, never from a request.
 */
export type Channel = {
  id: ChannelId;
  /** As a person reads it: "LinkedIn". */
  name: string;
  batches: "linkedin_batches" | "facebook_batches" | "x_batches";
  posts: "linkedin_posts" | "facebook_posts" | "x_posts";
  subject: Subject;
  /** The longest post Markie keeps for this network. */
  maxChars: number;
  /** How the network counts a text, when that is not its number of characters. */
  length?: (text: string) => number;
  /** The fewest characters a draft may have. 50 when not given. */
  minDraftChars?: number;
  /** More things for a person to check, particular to this network. */
  extraChecks?: (body: string) => string[];
  tones: readonly string[];
  toneLabels: Record<string, string>;
  toneGuide: Record<string, string>;
  defaultTone: string;
  /** The writer's instructions. */
  system: string;
  /** Where a link to a post on this network may point. */
  linkHosts: readonly string[];
  /** Whose posts the daily limit counts: one person's (their own account) or the organisation's (its Page). */
  capBy: "user" | "org";
};

/** How long the network counts a text. */
export const postLength = (channel: Channel, text: string) => (channel.length ? channel.length(text) : text.length);
/**
 * The most characters the database lets through when a post is claimed for sending. For a network
 * with its own way of counting this is only a backstop: the real limit was applied when the text was saved.
 */
export const rawCap = (channel: Channel) => (channel.length ? 4000 : channel.maxChars);

export const isToneOf = (channel: Channel, v: unknown): v is string => typeof v === "string" && channel.tones.includes(v);
