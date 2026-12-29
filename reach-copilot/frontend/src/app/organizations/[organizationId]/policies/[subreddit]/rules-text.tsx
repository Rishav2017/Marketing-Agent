import clsx from "clsx";

/** Outside text, shown exactly as it was pasted and never as markup. */
export function RulesText({ text, className }: { text: string; className?: string }) {
  if (!text.trim()) return <p className="text-muted">This subreddit has no written rules.</p>;
  return (
    <div
      role="region"
      aria-label="Rules as they were pasted"
      tabIndex={0}
      className={clsx(
        "focus-ring overflow-y-auto rounded-control border border-line bg-canvas p-3 text-small wrap-anywhere whitespace-pre-wrap",
        className,
      )}
    >
      {text}
    </div>
  );
}

export function Quote({ text }: { text: string }) {
  return (
    <blockquote className="border-l-2 border-line pl-3 text-small wrap-anywhere whitespace-pre-wrap text-muted">
      {text}
    </blockquote>
  );
}
