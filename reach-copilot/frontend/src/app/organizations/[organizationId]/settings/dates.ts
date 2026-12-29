/** A date without a time, such as "2026-12-28". It is the same day everywhere. */
export function formatDay(day: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(
    new Date(day),
  );
}

export { formatMoment } from "@/lib/format-date";
