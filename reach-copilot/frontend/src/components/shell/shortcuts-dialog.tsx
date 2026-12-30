import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog } from "@/components/ui/dialog";
import { setShortcutsOn, useShortcutPages, useShortcutsOn } from "./shortcuts";

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  const isOn = useShortcutsOn();
  const pages = useShortcutPages();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Keyboard shortcuts"
      description="They do nothing while you type, or while a menu or dialog is open."
    >
      <Checkbox
        label="Use keyboard shortcuts"
        hint="Saved in this browser."
        checked={isOn}
        onCheckedChange={setShortcutsOn}
      />
      <dl className="flex flex-col gap-2">
        <Shortcut does="Show this list">
          <Key>?</Key>
        </Shortcut>
        <Shortcut does="Go to the search of a page">
          <Key>/</Key>
        </Shortcut>
        {pages.map(({ label, shortcut }) => (
          <Shortcut key={shortcut} does={`Open ${label}`}>
            <Key>g</Key> then <Key>{shortcut}</Key>
          </Shortcut>
        ))}
      </dl>
    </Dialog>
  );
}

function Shortcut({ does, children }: { does: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt>{does}</dt>
      <dd className="shrink-0 text-muted">{children}</dd>
    </div>
  );
}

function Key({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-6 justify-center rounded-small border border-control bg-canvas px-1.5 font-sans text-small font-medium text-ink">
      {children}
    </kbd>
  );
}
