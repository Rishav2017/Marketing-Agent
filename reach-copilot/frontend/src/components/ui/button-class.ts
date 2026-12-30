import clsx from "clsx";

export interface ButtonStyle {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
}

const variants = {
  primary:
    "border-transparent bg-accent text-on-accent not-data-disabled:hover:bg-accent-hover not-data-disabled:active:bg-accent-pressed",
  secondary:
    "border-control bg-surface text-ink not-data-disabled:hover:bg-hover not-data-disabled:active:bg-pressed data-popup-open:bg-hover",
  ghost:
    "border-transparent text-ink not-data-disabled:hover:bg-hover not-data-disabled:active:bg-pressed data-popup-open:bg-hover",
  danger:
    "border-transparent bg-danger text-on-danger not-data-disabled:hover:bg-danger-hover not-data-disabled:active:bg-danger-pressed",
};

const sizes = {
  sm: "h-control-sm px-3 text-small",
  md: "h-control px-4 text-body",
  lg: "h-control-lg px-5 text-lead",
};

/** The look of a button, for links that should look like one. */
export function buttonClass({ variant = "primary", size = "md" }: ButtonStyle = {}) {
  return clsx(
    "focus-ring inline-flex shrink-0 items-center justify-center gap-2 rounded-control border font-medium whitespace-nowrap transition-colors select-none",
    "data-disabled:cursor-not-allowed data-disabled:aria-busy:cursor-progress",
    // A busy button keeps its colors; an unavailable one goes gray.
    "data-disabled:not-aria-busy:border-line data-disabled:not-aria-busy:bg-hover data-disabled:not-aria-busy:text-disabled",
    variants[variant],
    sizes[size],
  );
}
