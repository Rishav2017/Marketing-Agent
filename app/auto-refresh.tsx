"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-renders the page while background work is in progress. */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(id);
  }, [active, router]);
  return null;
}
