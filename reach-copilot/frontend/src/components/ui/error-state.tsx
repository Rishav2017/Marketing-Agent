"use client";

import { CircleAlert } from "lucide-react";
import { Button } from "./button";

interface ErrorStateProps {
  title: string;
  titleAs?: "h1" | "h2" | "h3" | "p";
  description: string;
  /** From ApiError, so support can find the request. */
  requestId?: string | null;
  onRetry?: () => void;
  retrying?: boolean;
}

export function ErrorState({
  title,
  titleAs: Title = "p",
  description,
  requestId,
  onRetry,
  retrying,
}: ErrorStateProps) {
  return (
    <div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
      <div role="alert" className="flex flex-col items-center gap-1">
        <CircleAlert aria-hidden className="mb-2 size-6 text-danger-ink" />
        <Title className="text-heading font-semibold">{title}</Title>
        <p className="max-w-form text-muted">{description}</p>
      </div>
      {requestId && <p className="text-small text-muted select-all">Reference: {requestId}</p>}
      {onRetry && (
        <div className="mt-4">
          <Button variant="secondary" loading={retrying} onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
