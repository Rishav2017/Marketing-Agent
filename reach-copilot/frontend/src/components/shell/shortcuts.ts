import { useEffect, useSyncExternalStore } from "react";
import { useOrganization } from "@/lib/organization";
import { navigation } from "./navigation";

const STORAGE_KEY = "reach-shortcuts";
/** How long after "g" the second key still counts. */
const SECOND_KEY_MS = 1500;

const listeners = new Set<() => void>();

/** For browsers that block storage. Then the choice lasts until the page is reloaded. */
let turnedOff = false;

function areOn() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off" && !turnedOff;
  } catch {
    return !turnedOff;
  }
}

/** Single keys can disturb speech input and screen readers, so people can turn them off. */
export function setShortcutsOn(on: boolean) {
  turnedOff = !on;
  try {
    localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  } catch {
    // See turnedOff.
  }
  listeners.forEach((listener) => listener());
}

export function useShortcutsOn() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    areOn,
    () => true,
  );
}

/** The pages that "g" and a letter open, for this person. */
export function useShortcutPages() {
  const { can, pagePath } = useOrganization();
  return [
    ...navigation
      .filter(({ needs }) => !needs || can(needs))
      .flatMap(({ label, path, shortcut }) => (shortcut ? [{ label, path, shortcut }] : [])),
    { label: "Notifications", path: "/notifications", shortcut: "n" },
  ].map(({ path, ...page }) => ({ ...page, href: pagePath(path) }));
}

/** Where keys have a meaning of their own: text, lists to choose from, menus and dialogs. */
const OWN_KEYS =
  "input, textarea, select, [contenteditable], [role=combobox], [role=listbox], [role=menu], [role=slider], [role=dialog], [role=alertdialog]";

/** Listens for the shortcuts that the help dialog lists. */
export function useShortcuts(showHelp: () => void) {
  const pages = useShortcutPages();

  useEffect(() => {
    let firstKeyAt = -Infinity;

    function onKeyDown(event: KeyboardEvent) {
      if (!areOn() || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest(OWN_KEYS)) return;
      if (document.querySelector("[role=dialog][data-open], [role=menu][data-open]")) return;

      const isSecond = event.timeStamp - firstKeyAt < SECOND_KEY_MS;
      firstKeyAt = -Infinity;
      if (isSecond) {
        const page = pages.find(({ shortcut }) => shortcut === event.key.toLowerCase());
        if (!page) return;
        event.preventDefault();
        // A click on the menu's own link, so that a page with unsaved text can still ask first.
        document.querySelector<HTMLAnchorElement>(`a[href="${page.href}"]`)?.click();
      } else if (event.key === "g") {
        firstKeyAt = event.timeStamp;
      } else if (event.key === "?") {
        event.preventDefault();
        showHelp();
      } else if (event.key === "/") {
        const search = [
          ...document.querySelectorAll<HTMLInputElement>("#content input[type=search]"),
        ].find((input) => input.checkVisibility?.() ?? true);
        if (!search) return;
        event.preventDefault();
        search.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });
}
