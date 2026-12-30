import clsx from "clsx";
import type { ReactNode } from "react";

interface CardProps {
  title?: ReactNode;
  titleAs?: "h2" | "h3";
  description?: ReactNode;
  /** Buttons at the right of the title. */
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function Card({
  title,
  titleAs: Title = "h2",
  description,
  actions,
  className,
  children,
}: CardProps) {
  return (
    <section
      className={clsx("flex flex-col gap-4 rounded-card border border-line bg-surface p-5", className)}
    >
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            {title && <Title className="text-heading font-semibold">{title}</Title>}
            {description && <p className="text-muted">{description}</p>}
          </div>
          {actions && <div className="flex gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
