// The hard rules. Everything here is plain code, so it holds whatever the AI says.
import twitter from 'twitter-text';
import { local, toUtc, addDays } from './time';

export const MAX_PER_DAY = 5, GAP_MS = 2 * 36e5, DUPLICATE_AT = 0.8;

export const countChars = (text: string) => twitter.parseTweet(text).weightedLength;
export const links = (text: string) => twitter.extractUrls(text);

/** Hashtags at the end go away; ones inside a sentence lose the # and stay as words. */
export function cleanText(text: string) {
  const tag = /(^|[\s(])#(?=[\p{N}_]*\p{L})([\p{L}\p{N}_]+)/gu;
  return text.replace(/\r\n/g, '\n')
    .replace(/(?:\s+#(?=[\p{N}_]*\p{L})[\p{L}\p{N}_]+)+\s*$/u, '')
    .replace(tag, '$1$2').replace(/[ \t]+\n/g, '\n').trim();
}
export function textProblem(text: string): string | null {
  if (!text.trim()) return 'The post is empty.';
  const n = countChars(text);
  if (n > 280) return `The post is ${n} characters. The limit is 280.`;
  if (links(text).length > 1) return 'Use at most one link in a post.';
  if (/^\s*\.?@/.test(text)) return 'A post cannot start with @, because X treats it as a reply.';
  return null;
}
/** Facts a person should check before this goes out. */
export const mustReview = (text: string) => /[\p{N}$€£₹@]/u.test(text.replace(/https?:\/\/\S+/g, ''));

const norm = (s: string) => s.toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function grams(s: string) {
  const m = new Map<string, number>(), t = ` ${norm(s)} `;
  for (let i = 0; i < t.length - 2; i++) { const g = t.slice(i, i + 3); m.set(g, (m.get(g) || 0) + 1); }
  return m;
}
export function similarity(a: string, b: string) {
  if (norm(a) === norm(b)) return 1;
  const x = grams(a), y = grams(b);
  let same = 0, total = 0;
  for (const [g, n] of x) { same += Math.min(n, y.get(g) || 0); total += n; }
  for (const n of y.values()) total += n;
  return total ? (2 * same) / total : 0;
}
export const findDuplicate = (text: string, others: string[]) => others.find(o => similarity(text, o) >= DUPLICATE_AT) ?? null;

export type Busy = { at: Date; hasLink: boolean };
export function slotProblem(at: Date, hasLink: boolean, busy: Busy[], tz: string, perDay: number): string | null {
  const cap = Math.min(perDay, MAX_PER_DAY), day = local(at, tz).date;
  const sameDay = busy.filter(b => local(b.at, tz).date === day);
  if (sameDay.length >= cap) return `That day already has ${cap} post${cap === 1 ? '' : 's'}, which is your daily limit.`;
  if (hasLink && sameDay.some(b => b.hasLink)) return 'That day already has a post with a link. The limit is one a day.';
  if (busy.some(b => Math.abs(b.at.getTime() - at.getTime()) < GAP_MS)) return 'Posts must be at least 2 hours apart.';
  return null;
}
/** First allowed time at or after the wanted time, between 7:00 and 22:00 local time. */
export function findSlot(now: Date, wanted: string, hasLink: boolean, busy: Busy[], tz: string, perDay: number): Date | null {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(wanted) ? wanted : '10:00';
  const today = local(now, tz).date;
  for (let d = 0; d < 30; d++) {
    const date = addDays(today, d);
    const tries: Date[] = [];
    for (let t = toUtc(date, time, tz).getTime(), end = toUtc(date, '22:00', tz).getTime(); t <= end; t += 9e5) tries.push(new Date(t));
    for (let t = toUtc(date, '07:00', tz).getTime(), end = toUtc(date, time, tz).getTime(); t < end; t += 9e5) tries.push(new Date(t));
    for (const t of tries) if (t.getTime() >= now.getTime() + 5 * 6e4 && !slotProblem(t, hasLink, busy, tz, perDay)) return t;
  }
  return null;
}
