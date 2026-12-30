import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/ui/theme-toggle";

/** The frame of pages outside the main app: the name on top, content in one column. */
export function PageFrame({ actions, children }: { actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link href="/" className="focus-ring rounded-small text-heading font-semibold">
          Reach Copilot
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          {actions}
        </div>
      </header>
      <main className="mx-auto w-full max-w-form flex-1 px-4 pt-6 pb-16 sm:pt-20">{children}</main>
    </div>
  );
}
