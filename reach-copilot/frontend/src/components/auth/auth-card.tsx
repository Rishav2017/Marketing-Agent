"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Card } from "@/components/ui/card";

interface AuthCardProps {
  title: string;
  description?: ReactNode;
  /** Set when this replaces what was on the page, so screen readers and keyboards follow. */
  focusTitle?: boolean;
  /** Links to related pages, under the card. */
  footer?: ReactNode;
  children?: ReactNode;
}

export function AuthCard({ title, description, focusTitle, footer, children }: AuthCardProps) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (focusTitle) heading.current?.focus();
  }, [focusTitle]);

  return (
    <div className="flex flex-col gap-5">
      <Card className="gap-5 sm:p-8">
        <div className="flex flex-col gap-1">
          <h1 ref={heading} tabIndex={-1} className="text-title font-semibold outline-none">
            {title}
          </h1>
          {description && <div className="text-muted wrap-anywhere">{description}</div>}
        </div>
        {children}
      </Card>
      {footer && (
        <div className="flex flex-col items-center gap-2 text-center text-muted">{footer}</div>
      )}
    </div>
  );
}
