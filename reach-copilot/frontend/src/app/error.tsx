"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/ui/error-state";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-prose flex-col justify-center px-6">
      <ErrorState
        titleAs="h1"
        title="This page could not be shown"
        description="Something went wrong on our side. Trying again often fixes it."
        onRetry={retry}
      />
    </main>
  );
}
