"use client";

import { Button as BaseButton } from "@base-ui/react/button";
import clsx from "clsx";
import type { ComponentProps, ReactNode } from "react";

type IconButtonProps = Omit<
  ComponentProps<typeof BaseButton>,
  "aria-label" | "children" | "className"
> & {
  /** Read by screen readers. Add a Tooltip when the icon alone may be unclear. */
  label: string;
  icon: ReactNode;
  className?: string;
};

export function IconButton({ label, icon, className, ...props }: IconButtonProps) {
  return (
    <BaseButton
      {...props}
      aria-label={label}
      className={clsx(
        "focus-ring inline-flex size-control-sm shrink-0 items-center justify-center rounded-control text-muted transition-colors",
        "not-data-disabled:hover:bg-hover not-data-disabled:hover:text-ink not-data-disabled:active:bg-pressed",
        "data-disabled:cursor-not-allowed data-disabled:text-disabled [&_svg]:size-4",
        className,
      )}
    >
      {icon}
    </BaseButton>
  );
}
