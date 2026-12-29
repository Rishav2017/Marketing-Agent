import clsx from "clsx";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/format-date";
import type { Thread } from "./thread-api";
import { isNewInTopTen } from "./wording";

/** Where a thread stands in ordinary Google searches. Never use it for the fresh list. */
export function GooglePosition({ thread }: { thread: Thread }) {
  const {
    google_position: now,
    previous_google_position: before,
    google_position_checked_at: checkedAt,
  } = thread;
  if (checkedAt === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small">
      {now === null ? (
        <span className="font-medium text-warning-ink">
          {before === null
            ? "Not on Google’s first page"
            : `Dropped off Google’s first page, was ${before}`}
        </span>
      ) : (
        <>
          <span className="font-medium">Google position {now}</span>
          {before !== null && <PositionChange now={now} before={before} />}
          {isNewInTopTen(thread) && <Badge tone="success">New in top 10</Badge>}
        </>
      )}
      <span className="text-muted">Checked on {formatDate(checkedAt)}</span>
    </div>
  );
}

export function PositionChange({ now, before }: { now: number; before: number }) {
  if (now === before) return <span className="text-muted">No change</span>;
  const isUp = now < before;
  const Icon = isUp ? ArrowUp : ArrowDown;
  return (
    <span
      className={clsx("inline-flex items-center gap-0.5", isUp ? "text-success-ink" : "text-danger-ink")}
    >
      <Icon aria-hidden className="size-3.5" />
      {isUp ? "Up" : "Down"} {Math.abs(now - before)}
    </span>
  );
}
