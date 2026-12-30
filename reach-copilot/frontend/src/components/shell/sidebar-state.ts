import { useSyncExternalStore } from "react";
import { SIDEBAR_STORAGE_KEY } from "./sidebar-script";

const listeners = new Set<() => void>();

/** The choice is kept on <html>, where the sidebar's width is read from it by CSS. */
export function setSidebarCollapsed(collapsed: boolean) {
  const value = collapsed ? "collapsed" : "open";
  document.documentElement.dataset.sidebar = value;
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, value);
  } catch {
    // Storage is blocked: the choice lasts until the page is reloaded.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSidebarCollapsed() {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.sidebar === "collapsed",
    () => false,
  );
}
