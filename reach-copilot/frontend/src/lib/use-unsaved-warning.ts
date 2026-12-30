import { useEffect } from "react";

const QUESTION = "Leave this page? Your changes are not saved yet.";

/** Asks before the person leaves with unsaved changes: by link, back button or closing the tab. */
export function useUnsavedWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;

    function onUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }

    // Links inside the app do not unload the page. Listening on the window comes before Next.js.
    function onClick(event: MouseEvent) {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if ((link.target && link.target !== "_self") || link.origin !== window.location.origin) return;
      if (link.pathname === window.location.pathname) return;
      if (!window.confirm(QUESTION)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    // Back and forward. Browsers without the Navigation API leave without asking.
    function onNavigate(event: Event) {
      const { navigationType, cancelable } = event as Event & { navigationType: string };
      if (navigationType === "traverse" && cancelable && !window.confirm(QUESTION)) {
        event.preventDefault();
      }
    }
    const navigation = (window as { navigation?: EventTarget }).navigation;

    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("click", onClick, true);
    navigation?.addEventListener("navigate", onNavigate);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("click", onClick, true);
      navigation?.removeEventListener("navigate", onNavigate);
    };
  }, [unsaved]);
}
