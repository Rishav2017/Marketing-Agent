const date = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const MINUTE = 60_000;
const UNITS = [
  ["year", 365 * 24 * 60 * MINUTE],
  ["month", 30 * 24 * 60 * MINUTE],
  ["day", 24 * 60 * MINUTE],
  ["hour", 60 * MINUTE],
  ["minute", MINUTE],
] as const;

/** How long ago something was, such as "3 days ago". A moment just ahead counts as now. */
export function formatAge(iso: string, now = Date.now()) {
  const age = now - Date.parse(iso);
  const [unit, length] = UNITS.find(([, length]) => age >= length) ?? ["minute", MINUTE];
  return age < MINUTE ? "just now" : relative.format(-Math.floor(age / length), unit);
}

export function formatDate(iso: string) {
  return date.format(new Date(iso));
}

/** A moment, in the reader's own time zone. */
export function formatMoment(moment: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(moment),
  );
}
