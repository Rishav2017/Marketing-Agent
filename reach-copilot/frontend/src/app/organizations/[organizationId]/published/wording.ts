import type { PublishedStatus } from "./published-api";

type Tone = "neutral" | "success" | "warning" | "danger";

export const STATUS_WORDS: Record<PublishedStatus, { label: string; tone: Tone }> = {
  live: { label: "Live", tone: "success" },
  removed: { label: "Removed", tone: "danger" },
  locked: { label: "Locked", tone: "warning" },
  deleted: { label: "Deleted", tone: "danger" },
  unknown: { label: "Unknown", tone: "neutral" },
};

export function replyTitle({
  thread_title: title,
  community,
}: {
  thread_title: string | null;
  community: string | null;
}) {
  return title ?? (community ? `Untitled thread in r/${community}` : "Untitled thread");
}
