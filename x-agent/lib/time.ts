const fmts = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  return f;
}
export function isTz(tz: string) { try { fmt(tz); return true; } catch { return false; } }

export function local(at: Date, tz: string) {
  const p = Object.fromEntries(fmt(tz).formatToParts(at).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** Turn a wall-clock date and time in a time zone into an exact moment. */
export function toUtc(date: string, time: string, tz: string) {
  const want = Date.parse(`${date}T${time}:00Z`);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const l = local(new Date(t), tz);
    t += want - Date.parse(`${l.date}T${l.time}:00Z`);
  }
  return new Date(t);
}
export const addDays = (date: string, n: number) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
/** The Monday that starts this date's week. */
export const weekOf = (date: string) => addDays(date, -((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7));

export function niceTime(at: Date, tz: string) {
  const day = local(at, tz).date, today = local(new Date(), tz).date;
  const t = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(at);
  const d = day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow'
    : new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(at);
  return `${d}, ${t}`;
}
