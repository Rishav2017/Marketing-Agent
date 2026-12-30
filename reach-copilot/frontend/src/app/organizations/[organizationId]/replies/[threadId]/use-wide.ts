import { useCallback, useSyncExternalStore } from "react";

/** The breakpoints of styles/tokens.css. */
const FROM = { lg: "(min-width: 64rem)", xl: "(min-width: 80rem)" };

function useFrom(breakpoint: keyof typeof FROM) {
  const media = FROM[breakpoint];
  const subscribe = useCallback(
    (onChange: () => void) => {
      const query = window.matchMedia(media);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    [media],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(media).matches,
    () => false,
  );
}

/** Whether all drafts are shown at once. Below that they are in tabs. */
export const useWide = () => useFrom("lg");

/** Whether the Studio has its three panels, each of which scrolls. */
export const useThreePanels = () => useFrom("xl");
