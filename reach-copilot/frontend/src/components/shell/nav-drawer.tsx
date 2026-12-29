"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Menu, X } from "lucide-react";
import { useRef, useState } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { NavLinks } from "./nav-links";

/** The navigation on small screens. */
export function NavDrawer() {
  const [open, setOpen] = useState(false);
  const followed = useRef(false);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        followed.current = false;
        setOpen(next);
      }}
    >
      <Dialog.Trigger
        render={<IconButton label="Open menu" icon={<Menu aria-hidden />} className="lg:hidden" />}
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-scrim transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup
          // A followed link leads to the content. Otherwise back to the button.
          finalFocus={() => (followed.current ? document.getElementById("content") : true)}
          className="fixed inset-y-0 left-0 flex w-64 max-w-[calc(100%-3rem)] flex-col gap-3 overflow-y-auto border-r border-line bg-raised p-3 text-ink shadow-overlay outline-none transition-transform data-ending-style:-translate-x-full data-starting-style:-translate-x-full"
        >
          <div className="flex h-control shrink-0 items-center justify-between">
            <Dialog.Title className="px-2.5 text-heading font-semibold">Reach Copilot</Dialog.Title>
            <Dialog.Close render={<IconButton label="Close menu" icon={<X aria-hidden />} />} />
          </div>
          <nav aria-label="Main">
            <NavLinks
              onFollow={() => {
                followed.current = true;
                setOpen(false);
              }}
            />
          </nav>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
