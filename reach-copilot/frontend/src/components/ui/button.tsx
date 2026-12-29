"use client";

import { Button as BaseButton } from "@base-ui/react/button";
import clsx from "clsx";
import { LoaderCircle } from "lucide-react";
import type { ComponentProps } from "react";
import { buttonClass, type ButtonStyle } from "./button-class";

export type ButtonProps = Omit<ComponentProps<typeof BaseButton>, "className" | "render"> &
  ButtonStyle & {
    className?: string;
    /** Shows a spinner and ignores clicks, but keeps keyboard focus where it is. */
    loading?: boolean;
  };

export function Button({
  variant,
  size,
  loading = false,
  disabled = false,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      {...props}
      disabled={disabled || loading}
      focusableWhenDisabled={loading}
      aria-busy={loading || undefined}
      className={clsx(buttonClass({ variant, size }), className)}
    >
      {loading && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
      {children}
    </BaseButton>
  );
}
