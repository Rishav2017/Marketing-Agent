const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 366; // as in src/reach_copilot/analytics/period.py

/** Whole days in UTC such as "2026-12-29", both included. */
export interface Period {
  firstDay: string;
  lastDay: string;
}

export const PRESETS = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 365 days" },
] as const;
export const DEFAULT_PRESET = "30";

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function lastDays(count: number, now = Date.now()): Period {
  return { firstDay: isoDay(now - (count - 1) * DAY_MS), lastDay: isoDay(now) };
}

/** What is wrong with days that a person chose, or null. */
export function problemWith({ firstDay, lastDay }: Period, now = Date.now()) {
  const [first, last] = [firstDay, lastDay].map((day) =>
    /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN,
  );
  if (Number.isNaN(first) || Number.isNaN(last)) return "Choose both days.";
  if (firstDay < "2000-01-01") return "The first day is too long ago.";
  if (first > last) return "The first day must not be after the last day.";
  if (lastDay > isoDay(now)) return "The last day must not be in the future.";
  if ((last - first) / DAY_MS >= MAX_DAYS) return `Choose at most ${MAX_DAYS} days.`;
  return null;
}

/** Reads the address. `preset` is null for days that a person chose. */
export function readPeriod(address: { get(name: string): string | null } | null) {
  const chosen = { firstDay: address?.get("from") ?? "", lastDay: address?.get("to") ?? "" };
  if (problemWith(chosen) === null) return { preset: null, period: chosen };
  const asked = address?.get("days");
  const preset = PRESETS.find(({ value }) => value === asked)?.value ?? DEFAULT_PRESET;
  return { preset, period: lastDays(Number(preset)) };
}
