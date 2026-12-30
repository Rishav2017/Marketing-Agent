import type { ReactNode } from "react";

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  titleAs?: "h1" | "h2" | "h3" | "p";
  /** Say why it is empty and what to do next. */
  description: ReactNode;
  action?: ReactNode;
}

export function EmptyState({
  icon,
  title,
  titleAs: Title = "p",
  description,
  action,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
      {icon && <div className="mb-2 text-muted [&_svg]:size-6">{icon}</div>}
      <Title className="text-heading font-semibold">{title}</Title>
      <div className="max-w-form text-muted">{description}</div>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
