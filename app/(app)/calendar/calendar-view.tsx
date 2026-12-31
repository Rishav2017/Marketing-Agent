"use client";

import "temporal-polyfill/global";
import "@schedule-x/theme-default/dist/index.css";
import { createViewMonthAgenda, createViewMonthGrid, createViewWeek } from "@schedule-x/calendar";
import { ScheduleXCalendar, useNextCalendarApp } from "@schedule-x/react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

type Item = { id: string; kind: string; title: string; at: string; href: string };

// One colour per kind of entry. The legend under the calendar uses the same ones (globals.css).
const COLORS: Record<string, { main: string; light: string; dark: string }> = {
  scheduled: { main: "#3b82f6", light: "#dbeafe", dark: "#1e3a8a" },
  posted: { main: "#22a565", light: "#d9f5e5", dark: "#14532d" },
  missed: { main: "#e5484d", light: "#fde2e3", dark: "#7f1d1d" },
  article: { main: "#8b5cf6", light: "#ede9fe", dark: "#4c1d95" },
  ads: { main: "#d97706", light: "#fdecc8", dark: "#78350f" },
  reddit: { main: "#f0562a", light: "#fde4da", dark: "#7c2d12" },
  audit: { main: "#0d9488", light: "#ccf0ec", dark: "#134e4a" },
};

const calendars = Object.fromEntries(
  Object.entries(COLORS).map(([kind, c]) => [
    kind,
    {
      colorName: kind,
      lightColors: { main: c.main, container: c.light, onContainer: "#111827" },
      darkColors: { main: c.main, container: c.dark, onContainer: "#f3f4f6" },
    },
  ]),
);

const monthGrid = createViewMonthGrid();

const isDark = () => {
  const theme = document.documentElement.getAttribute("data-theme");
  return theme === "light" ? false : theme === "system" ? window.matchMedia("(prefers-color-scheme: dark)").matches : true;
};

/** The month and week grid. Entries are read-only here: clicking one opens the page it belongs to. */
export function CalendarView({ items, timeZone, labels }: { items: Item[]; timeZone: string; labels: Record<string, string> }) {
  const router = useRouter();
  // Kinds of entry the person has switched off for now.
  const [hidden, setHidden] = useState<string[]>([]);
  const events = useMemo(
    () =>
      items.map((i) => {
        const start = Temporal.Instant.from(i.at).toZonedDateTimeISO(timeZone);
        // Half an hour wide, so it can be seen and clicked in the week view.
        return { id: i.id, title: i.title, start, end: start.add({ minutes: 30 }), calendarId: i.kind, _href: i.href };
      }),
    [items, timeZone],
  );
  const kinds = useMemo(() => Object.keys(COLORS).filter((k) => items.some((i) => i.kind === k)), [items]);
  const calendar = useNextCalendarApp({
    views: [monthGrid, createViewWeek(), createViewMonthAgenda()],
    defaultView: monthGrid.name,
    timezone: timeZone as never,
    // Today on the organisation's clock, which may not be the browser's date.
    selectedDate: Temporal.Now.plainDateISO(timeZone),
    isDark: typeof document === "undefined" ? true : isDark(),
    calendars,
    dayBoundaries: { start: "06:00", end: "24:00" },
    weekOptions: { gridHeight: 900, eventWidth: 96 },
    monthGridOptions: { nEventsPerDay: 3 },
    events,
    callbacks: {
      onEventClick: (event) => {
        const href = (event as { _href?: unknown })._href;
        // Only ever a path inside this app.
        if (typeof href === "string" && href.startsWith("/") && !href.startsWith("//")) router.push(href);
      },
    },
  });

  // Follow the look picked in Settings while the page is open.
  useEffect(() => {
    if (!calendar) return;
    const apply = () => calendar.setTheme(isDark() ? "dark" : "light");
    apply();
    const watcher = new MutationObserver(apply);
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watcher.disconnect();
  }, [calendar]);

  useEffect(() => {
    calendar?.events.set(events.filter((e) => !hidden.includes(e.calendarId)));
  }, [calendar, events, hidden]);

  return (
    <>
      {kinds.length > 0 && (
        <div className="cal-filters" role="group" aria-label="Show on the calendar">
          {kinds.map((k) => {
            const on = !hidden.includes(k);
            return (
              <button key={k} type="button" className={`cal-filter${on ? " on" : ""}`} aria-pressed={on} onClick={() => setHidden((h) => (on ? [...h, k] : h.filter((x) => x !== k)))}>
                <span className={`cal-dot k-${k}`} aria-hidden="true" />
                {labels[k] ?? k}
                <span className="cal-filter-n">{items.filter((i) => i.kind === k).length}</span>
              </button>
            );
          })}
        </div>
      )}
      <ScheduleXCalendar calendarApp={calendar} />
    </>
  );
}
