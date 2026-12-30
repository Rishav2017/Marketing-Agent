"use client";

import { LogOut, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { signOut } from "@/app/actions";
import { THEME_COOKIE, THEMES, type Theme } from "@/app/theme";

const LABELS: Record<Theme, string> = { light: "Light", dark: "Dark", system: "System" };

/** Switch the page now and remember the choice for a year. */
function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax`;
}

/** The foot of the sidebar: who is signed in, and a settings button for theme and log out. */
export function SettingsMenu({ email, initialTheme }: { email: string; initialTheme: Theme }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState(initialTheme);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function pick(next: Theme) {
    setTheme(next);
    applyTheme(next);
  }

  return (
    <div className="settings" ref={root}>
      {open && (
        <div className="settings-menu" role="menu">
          <div className="settings-label">Theme</div>
          <div className="theme-seg" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button key={t} type="button" role="radio" aria-checked={theme === t} className={theme === t ? "on" : ""} onClick={() => pick(t)}>
                {LABELS[t]}
              </button>
            ))}
          </div>
          <form action={signOut}>
            <button className="settings-item" role="menuitem">
              <LogOut size={18} aria-hidden /> Log out
            </button>
          </form>
        </div>
      )}
      <span className="avatar">{email.slice(0, 1).toUpperCase()}</span>
      <span className="user-email" title={email}>
        {email}
      </span>
      <button type="button" className="icon-btn" title="Settings" aria-label="Settings" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Settings size={18} aria-hidden />
      </button>
    </div>
  );
}
