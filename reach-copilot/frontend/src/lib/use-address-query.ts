import { useSearchParams } from "next/navigation";
import { useCallback } from "react";

/**
 * The part of the address after "?", for lists whose filters and page can be linked to.
 * `change` sets values, and removes those that are null. Next.js follows the history calls.
 */
export function useAddressQuery() {
  const query = useSearchParams();
  const change = useCallback(
    (changes: Record<string, string | null>, { addsToHistory = false } = {}) => {
      const next = new URLSearchParams(window.location.search);
      for (const [name, value] of Object.entries(changes)) {
        if (value === null) next.delete(name);
        else next.set(name, value);
      }
      const address = next.size > 0 ? `?${next}` : window.location.pathname;
      if (addsToHistory) window.history.pushState(null, "", address);
      else window.history.replaceState(null, "", address);
    },
    [],
  );
  return { query, change };
}
