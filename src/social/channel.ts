import type { Subject } from "../budget";

export type ChannelId = "linkedin" | "facebook";

/**
 * A network Markie writes posts for. Everything that differs between networks is here;
 * drafting, checks, review and the once-only posting are shared (the files next to this one).
 * Table names come only from these constants, never from a request.
 */
export type Channel = {
  id: ChannelId;
  /** As a person reads it: "LinkedIn". */
  name: string;
  batches: "linkedin_batches" | "facebook_batches";
  posts: "linkedin_posts" | "facebook_posts";
  subject: Subject;
  /** The longest post Markie keeps for this network. */
  maxChars: number;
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

export const isToneOf = (channel: Channel, v: unknown): v is string => typeof v === "string" && channel.tones.includes(v);
