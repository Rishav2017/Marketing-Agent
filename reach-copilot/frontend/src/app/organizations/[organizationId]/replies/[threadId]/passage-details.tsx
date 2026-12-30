import { Badge } from "@/components/ui/badge";
import type { Passage } from "../reply-api";

/** One passage of the knowledge base, closed at first. */
export function PassageDetails({ passage }: { passage: Passage | undefined }) {
  if (!passage) {
    return <p className="text-small text-muted">This passage is no longer in your knowledge base.</p>;
  }
  const { source_name: name, heading, page, text, is_current: isCurrent } = passage;
  const place = [name, heading, page !== null && `page ${page}`].filter(Boolean).join(" · ");
  return (
    <details className="text-small wrap-anywhere">
      <summary className="focus-ring cursor-pointer rounded-small text-accent-ink">{place}</summary>
      <p className="mt-1 rounded-control bg-canvas p-3 whitespace-pre-wrap">{text}</p>
      {!isCurrent && (
        <p className="mt-1">
          <Badge tone="warning">Changed since</Badge> The source no longer says exactly this, so it
          supports nothing.
        </p>
      )}
    </details>
  );
}
