import type { Category, Kind, Status } from "./knowledge-api";

export const CATEGORIES: Record<Category, string> = {
  website: "Website",
  product_docs: "Product documentation",
  faq: "Questions and answers",
  internal: "Internal, approved for replies",
};

export const KINDS: Record<Kind, string> = {
  web_page: "Website page",
  file: "File",
  text: "Pasted text",
};

export const STATUSES = {
  queued: { label: "Waiting to be read", tone: "neutral" },
  processing: { label: "Being read", tone: "accent" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
} as const satisfies Record<Status, { label: string; tone: string }>;

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
