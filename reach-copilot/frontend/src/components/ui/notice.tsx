import clsx from "clsx";
import { CircleAlert, CircleCheck } from "lucide-react";
import type { ReactNode } from "react";

interface NoticeProps {
  tone: "success" | "danger";
  children: ReactNode;
}

/** A message inside a page or form. Screen readers read it out when it appears. */
export function Notice({ tone, children }: NoticeProps) {
  const danger = tone === "danger";
  const Icon = danger ? CircleAlert : CircleCheck;
  return (
    <div
      role={danger ? "alert" : "status"}
      className={clsx(
        "flex gap-2 rounded-control p-3",
        danger ? "bg-danger-soft text-danger-ink" : "bg-success-soft text-success-ink",
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-4.5 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </div>
  );
}
