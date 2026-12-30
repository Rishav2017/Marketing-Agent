"use client";

import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

interface TabsProps {
  /** Names the group for screen readers. */
  label: string;
  tabs: readonly { value: string; label: ReactNode; content: ReactNode; disabled?: boolean }[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}

export function Tabs({ label, tabs, value, defaultValue, onValueChange }: TabsProps) {
  return (
    <BaseTabs.Root
      value={value}
      defaultValue={defaultValue ?? tabs[0]?.value}
      onValueChange={(next: string) => onValueChange?.(next)}
      className="flex flex-col gap-4"
    >
      <BaseTabs.List
        aria-label={label}
        className="flex gap-5 overflow-x-auto border-b border-line"
      >
        {tabs.map((tab) => (
          <BaseTabs.Tab
            key={tab.value}
            value={tab.value}
            disabled={tab.disabled}
            className="h-control-lg shrink-0 rounded-small border-b-2 border-transparent px-0.5 font-medium whitespace-nowrap text-muted transition-colors not-data-disabled:hover:text-ink not-data-disabled:active:text-accent-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus data-active:rounded-b-none data-active:border-accent data-active:text-ink data-disabled:cursor-not-allowed data-disabled:text-disabled"
          >
            {tab.label}
          </BaseTabs.Tab>
        ))}
      </BaseTabs.List>
      {tabs.map((tab) => (
        <BaseTabs.Panel key={tab.value} value={tab.value} className="focus-ring rounded-small">
          {tab.content}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  );
}
