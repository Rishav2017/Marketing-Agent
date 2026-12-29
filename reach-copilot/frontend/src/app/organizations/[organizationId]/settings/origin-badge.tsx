import { Badge } from "@/components/ui/badge";

const labels = {
  website: "Found on your website",
  ai_suggestion: "AI suggestion",
  generated: "Generated",
};

export type Origin = keyof typeof labels | "user";

/** Where a text came from. Nothing is shown for what a person typed. */
export function OriginBadge({ origin }: { origin: Origin }) {
  return origin === "user" ? null : <Badge>{labels[origin]}</Badge>;
}
