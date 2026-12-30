"use client";

import { Menu } from "@base-ui/react/menu";
import clsx from "clsx";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { menuItemClass, popupClass } from "./popup-class";

interface DropdownMenuProps {
  /** The Button or IconButton that opens it. */
  trigger: ReactElement;
  align?: "start" | "end";
  children: ReactNode;
}

export function DropdownMenu({ trigger, align = "start", children }: DropdownMenuProps) {
  return (
    <Menu.Root>
      <Menu.Trigger render={trigger} />
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align={align} className="z-10 outline-none">
          <Menu.Popup
            className={clsx(
              popupClass,
              "max-h-(--available-height) max-w-(--available-width) min-w-44 overflow-y-auto p-1",
            )}
          >
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

interface MenuItemProps {
  icon?: ReactNode;
  /** For actions that delete or cannot be undone. */
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}

export function MenuItem({ icon, danger, disabled, onClick, children }: MenuItemProps) {
  return (
    <Menu.Item
      disabled={disabled}
      onClick={onClick}
      className={clsx(menuItemClass, "[&_svg]:size-4", danger && "not-data-disabled:text-danger-ink")}
    >
      {icon}
      {children}
    </Menu.Item>
  );
}

interface MenuLinkProps {
  href: string;
  /** Marks the entry that is open now. */
  current?: boolean;
  children: ReactNode;
}

export function MenuLink({ href, current, children }: MenuLinkProps) {
  return (
    <Menu.LinkItem
      closeOnClick
      render={<Link href={href} />}
      aria-current={current || undefined}
      className={clsx(menuItemClass, "[&_svg]:size-4 [&_svg]:shrink-0")}
    >
      {children}
    </Menu.LinkItem>
  );
}

/** Entries under a line of text that is not an entry itself. */
export function MenuSection({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="px-2 py-1.5 text-small text-muted wrap-anywhere">
        {label}
      </Menu.GroupLabel>
      {children}
    </Menu.Group>
  );
}

export function MenuSeparator() {
  return <Menu.Separator className="my-1 h-px bg-line" />;
}
