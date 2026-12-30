import clsx from "clsx";
import type { ReactNode } from "react";

/** A gray stand-in. Give it the size of the content it replaces, for example "h-5 w-40". */
export function Skeleton({ className }: { className: string }) {
  return <div aria-hidden className={clsx("animate-pulse rounded-small bg-pressed", className)} />;
}

/** Wraps skeletons and tells screen readers what is loading. */
export function Loading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="status">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}
