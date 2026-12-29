"use client";

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useRef, type ReactElement, type ReactNode } from "react";
import { IconButton } from "./icon-button";

const FIRST_INPUT =
  "input:not([aria-hidden=true]):enabled, textarea:enabled, [role=combobox]:enabled";

interface DialogProps {
  /** The Button that opens it. Leave out when `open` is controlled. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons at the bottom. Wrap one in DialogClose to close the dialog. */
  actions?: ReactNode;
  children?: ReactNode;
}

export function Dialog({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  actions,
  children,
}: DialogProps) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange?.(next)}>
      {trigger && <BaseDialog.Trigger render={trigger} />}
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 bg-scrim transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0 supports-[-webkit-touch-callout:none]:absolute supports-[-webkit-touch-callout:none]:min-h-dvh" />
        <BaseDialog.Popup
          ref={popup}
          // A form starts at its first input, not at the button that closes it.
          initialFocus={(openedBy) =>
            (openedBy !== "touch" && popup.current?.querySelector<HTMLElement>(FIRST_INPUT)) || true
          }
          className="fixed top-1/2 left-1/2 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-dialog -translate-1/2 flex-col gap-5 overflow-y-auto rounded-card border border-line bg-raised p-5 text-ink shadow-overlay outline-none transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <BaseDialog.Title className="text-heading font-semibold">{title}</BaseDialog.Title>
              {description && (
                <BaseDialog.Description className="text-muted">{description}</BaseDialog.Description>
              )}
            </div>
            <BaseDialog.Close
              render={<IconButton label="Close" icon={<X aria-hidden />} className="-mt-1 -mr-1" />}
            />
          </div>
          {children}
          {actions && <div className="flex flex-wrap justify-end gap-2">{actions}</div>}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export function DialogClose({ children }: { children: ReactElement }) {
  return <BaseDialog.Close render={children} />;
}
