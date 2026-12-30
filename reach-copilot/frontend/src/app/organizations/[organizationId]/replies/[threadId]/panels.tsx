import clsx from "clsx";
import type { ReactNode } from "react";
import { useThreePanels } from "./use-wide";

/** The drafts are what people read and write most, so they get the most room. */
export const THREE_COLUMNS = "xl:grid-cols-[4fr_4fr_5fr]";

interface PanelsProps {
  thread: ReactNode;
  research: ReactNode;
  drafts: ReactNode;
}

/**
 * Three panels that scroll by themselves on wide screens, so that the thread stays in sight while
 * somebody writes. Below that the same elements stand in two columns, then in one: only styles
 * change with the width, so nothing typed or open is lost. The order is always the same.
 */
export function Panels({ thread, research, drafts }: PanelsProps) {
  return (
    <div className={clsx("flex flex-col gap-6 xl:grid xl:items-start", THREE_COLUMNS)}>
      <div className="grid items-start gap-6 lg:grid-cols-2 xl:contents">
        <Panel name="Thread" twoColumns>
          {thread}
        </Panel>
        <Panel name="Research and rules" twoColumns>
          {research}
        </Panel>
      </div>
      <Panel name="Writing and approval">{drafts}</Panel>
    </div>
  );
}

interface PanelProps {
  name: string;
  /** Its parts take their own places in the two columns below the widest screens. */
  twoColumns?: boolean;
  children: ReactNode;
}

function Panel({ name, twoColumns, children }: PanelProps) {
  const scrolls = useThreePanels();
  return (
    <div
      role={scrolls ? "region" : undefined}
      aria-label={scrolls ? name : undefined}
      // So that the arrow keys can scroll it.
      tabIndex={scrolls ? 0 : undefined}
      className={clsx(
        "gap-6 xl:sticky xl:top-18 xl:flex xl:max-h-[max(24rem,calc(100dvh-5.5rem))] xl:flex-col xl:overflow-y-auto",
        // Keeps the focus rings of what is inside from being cut off.
        "focus-ring rounded-card xl:-m-1 xl:p-1",
        twoColumns ? "contents" : "flex flex-col",
      )}
    >
      {children}
    </div>
  );
}
