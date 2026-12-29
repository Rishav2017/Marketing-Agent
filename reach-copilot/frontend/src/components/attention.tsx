import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

/** Something to know before going on. Nothing has failed, so it is not an alert. */
export function Attention({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-2 rounded-control bg-warning-soft p-3 text-warning-ink">
      <TriangleAlert aria-hidden className="mt-0.5 size-4.5 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">{children}</div>
    </div>
  );
}
