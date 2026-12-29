import { useMemo, useSyncExternalStore } from "react";

/**
 * Follows the address bar, as Next.js does. Use it in place of the real one:
 * vi.mock("next/navigation", async (original) => ({
 *   ...(await original<typeof import("next/navigation")>()),
 *   ...(await import("@/test/address-bar")),
 * }));
 */
export function useSearchParams() {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  return useMemo(() => new URLSearchParams(search), [search]);
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

for (const name of ["pushState", "replaceState"] as const) {
  const change = window.history[name].bind(window.history);
  window.history[name] = (...values) => {
    change(...values);
    listeners.forEach((listener) => listener());
  };
}
