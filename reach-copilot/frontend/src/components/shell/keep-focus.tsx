"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const GROUPS = "section, form, fieldset, nav, main, [role=region], [role=group]";

/**
 * Keeps the keyboard focus near where it was. When a page opens, it goes to the content. When
 * the focused button is deleted, hidden or disabled, browsers drop the focus to the top of the
 * page. Then it goes to the heading of the nearest part that is still there. A page that moves the
 * focus itself comes first.
 */
export function KeepFocus() {
  const pathname = usePathname();
  const shownPath = useRef(pathname);

  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    const main = document.getElementById("content");
    const focused = document.activeElement;
    if (!focused || !main?.contains(focused) || !canHoldFocus(focused)) {
      main?.focus({ preventScroll: true });
    }
  }, [pathname]);

  useEffect(() => {
    /** The element in the content that had the focus last, and everything around it. */
    let path: Element[] = [];
    let timer: ReturnType<typeof setTimeout>;

    function remember({ target }: FocusEvent) {
      const main = document.getElementById("content");
      if (!(target instanceof Element) || !main?.contains(target)) return;
      path = [];
      for (let at: Element | null = target; at && main.contains(at); at = at.parentElement) {
        path.push(at);
      }
    }

    function rescue() {
      const focused = document.activeElement;
      if (focused && focused !== document.body && canHoldFocus(focused)) return;
      if (path.length === 0 || canHoldFocus(path[0])) return;
      const group = path.slice(1).find((element) => element.matches(GROUPS) && canHoldFocus(element));
      const target = group?.querySelector("h1, h2, h3, h4") ?? group;
      if (!(target instanceof HTMLElement)) return;
      if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest" });
    }

    // Waits a moment, so that a page or a closing dialog can move the focus itself.
    const observer = new MutationObserver(() => {
      if (path.length === 0 || canHoldFocus(path[0])) return;
      clearTimeout(timer);
      timer = setTimeout(rescue, 50);
    });

    // Someone who clicked beside everything does not expect the focus to come back.
    function leave() {
      setTimeout(() => {
        if (document.activeElement === document.body && canHoldFocus(path[0])) path = [];
      });
    }

    document.addEventListener("focusin", remember);
    document.addEventListener("pointerdown", leave);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["disabled", "hidden"],
    });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("focusin", remember);
      document.removeEventListener("pointerdown", leave);
    };
  }, []);

  return null;
}

function canHoldFocus(element: Element | undefined) {
  if (!element?.isConnected || element.matches(":disabled")) return false;
  return element.checkVisibility?.() ?? !element.closest("[hidden]");
}
