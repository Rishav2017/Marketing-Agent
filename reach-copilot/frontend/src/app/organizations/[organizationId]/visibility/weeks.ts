const DAY_MS = 24 * 60 * 60 * 1000;

const long = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const short = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The Monday that starts an ISO week such as "2026-W53". */
export function weekStart(week: string) {
  const [year, number] = week.split("-W").map(Number);
  // January 4 is always in week 1.
  const january4 = new Date(Date.UTC(year, 0, 4));
  const weekday = (january4.getUTCDay() + 6) % 7;
  return new Date(january4.getTime() + ((number - 1) * 7 - weekday) * DAY_MS);
}

function weekName(monday: Date) {
  // The Thursday decides which year a week belongs to.
  const thursday = new Date(monday.getTime() + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const number = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY_MS)) + 1;
  return `${year}-W${String(number).padStart(2, "0")}`;
}

/** Every week from the first to the last, also those that were not checked. */
export function allWeeksBetween(weeks: readonly string[]) {
  const sorted = [...weeks].sort();
  if (sorted.length === 0) return [];
  const end = weekStart(sorted.at(-1)!).getTime();
  const result: string[] = [];
  for (let time = weekStart(sorted[0]).getTime(); time <= end; time += 7 * DAY_MS) {
    result.push(weekName(new Date(time)));
  }
  return result;
}

export const longDate = (week: string) => long.format(weekStart(week));
export const weekLabel = (week: string) => `Week of ${longDate(week)}`;
export const shortWeekLabel = (week: string) => short.format(weekStart(week));
