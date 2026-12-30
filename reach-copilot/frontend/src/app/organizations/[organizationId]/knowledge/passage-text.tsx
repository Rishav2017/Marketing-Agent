import type { Passage } from "./knowledge-api";

/** Outside text, shown as plain text and never as markup. */
export function PassageText({ passage: { heading, page, text } }: { passage: Passage }) {
  return (
    <div className="flex flex-col gap-1">
      {(heading || page !== null) && (
        <p className="text-small wrap-anywhere text-muted">
          {[heading, page !== null && `Page ${page}`].filter(Boolean).join(" · ")}
        </p>
      )}
      <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>
    </div>
  );
}
