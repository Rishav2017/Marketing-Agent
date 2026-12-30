import { useEffect, useRef } from "react";

const ID = "announcements";

/** Always on the page, because screen readers miss a live region that arrives with its message. */
export function Announcer() {
  return <div id={ID} aria-live="polite" className="sr-only" />;
}

/** Lets a screen reader say something that others see happen on the page. */
export function announce(message: string) {
  const region = document.getElementById(ID);
  // The same words twice would be no change, and so stay silent.
  if (region) region.textContent = region.textContent === message ? `${message}\u00a0` : message;
}

/**
 * Announces the message whenever it is another one, but not the first, which is there when the
 * page opens. Pass null while there is nothing to say, for example during loading.
 */
export function useAnnounceChange(message: string | null) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (message === null) return;
    if (last.current !== null && last.current !== message) announce(message);
    last.current = message;
  }, [message]);
}

/** Announces how many results a new search or filter has. Pass undefined until they are there. */
export function useAnnounceResults(total: number | undefined, search: string) {
  const words = `${total} ${total === 1 ? "result" : "results"}`;
  useAnnounceChange(total === undefined ? null : search ? `${words} for ${search}` : words);
}
