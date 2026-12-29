"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

const QUIET_MS = 2 * 60 * 1000;

interface CheckProgressProps {
  answered: number;
  failed: number;
  pending: number;
  /** Left out for people who may not start a check. */
  onRestart?: () => void;
  restarting: boolean;
}

export function CheckProgress({
  answered,
  failed,
  pending,
  onRestart,
  restarting,
}: CheckProgressProps) {
  const done = answered + failed;
  const total = done + pending;
  return (
    <section
      aria-label="Progress of this week's check"
      className="flex flex-col gap-3 rounded-card border border-line bg-surface p-5"
    >
      <p role="status" className="font-medium">
        Asking the engines. {done} of {total} done
        {failed > 0 && `, ${failed} failed`}.
      </p>
      <progress
        aria-label="Answers in, over all engines"
        max={total}
        value={done}
        className="h-2 w-full overflow-hidden rounded-full bg-pressed accent-accent [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-pressed [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-accent"
      />
      {/* The key starts the wait again whenever something arrives. */}
      <Quiet key={pending} onRestart={onRestart} restarting={restarting} />
    </section>
  );
}

function Quiet({ onRestart, restarting }: Pick<CheckProgressProps, "onRestart" | "restarting">) {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!quiet) {
    return (
      <p className="text-small text-muted">
        This can take several minutes. You can leave this page; the check goes on.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-small text-muted">Nothing has arrived for a while.</p>
      {onRestart && (
        <Button variant="secondary" size="sm" loading={restarting} onClick={onRestart}>
          Start it again
        </Button>
      )}
    </div>
  );
}
