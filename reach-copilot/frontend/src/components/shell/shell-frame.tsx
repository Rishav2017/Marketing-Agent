import type { ReactNode } from "react";
import { isDemoSite } from "@/lib/demo-site";
import { DemoBar } from "./demo-bar";

interface ShellFrameProps {
  sidebar?: ReactNode;
  topBar?: ReactNode;
  children?: ReactNode;
}

/** The places of the app shell. Shown empty until the account is known, so nothing jumps. */
export function ShellFrame({ sidebar, topBar, children }: ShellFrameProps) {
  return (
    <div className="flex min-h-dvh">
      <a
        href="#content"
        className="focus-ring sr-only rounded-control bg-raised px-4 py-2 font-medium text-accent-ink shadow-raised focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-2"
      >
        Skip to content
      </a>
      <div className="sticky top-0 hidden h-dvh w-60 shrink-0 overflow-y-auto border-r border-line bg-surface in-data-[sidebar=collapsed]:w-16 lg:block">
        {sidebar}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          data-top-bar
          className="sticky top-0 z-1 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-4 sm:px-6"
        >
          {topBar}
        </header>
        {isDemoSite() && <DemoBar />}
        <main
          id="content"
          tabIndex={-1}
          className="mx-auto w-full max-w-page flex-1 px-4 py-6 outline-none sm:px-6"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
