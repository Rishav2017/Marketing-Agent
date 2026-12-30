import { z } from 'zod';
import { askJson, Friendly } from './ai';
import { q, tx } from './db';
import { sendEmail } from './email';
import { env } from './env';
import { cleanImages } from './images';
import { publishDue, recentTexts } from './posts';
import { guard, merge, MANY, ONE, profileSchema, type Profile } from './profile';
import { PROMPT_A, PROMPT_B } from './prompts';
import { cleanText, findDuplicate, links, mustReview, textProblem } from './rules';
import { getPage, newsItems, readSite } from './site';
import { readDueStats, results, syncOwnPosts } from './stats';
import { local, weekOf } from './time';

type User = { id: string; email: string; verified?: boolean; tz: string; product_url: string | null; user_notes: string };
type Job = { id: string; user_id: string; kind: 'research' | 'drafts'; key: string; attempts: number };

const step = (job: Job, s: string) => q('update jobs set step=$2 where id=$1', [job.id, s]);
export const enqueue = (userId: string, kind: Job['kind'], key: string) => q(`insert into jobs (user_id, kind, key) values ($1,$2,$3) on conflict do nothing returning id`, [userId, kind, key]);
const connected = async (userId: string) => (await q(`select username, bio from x_accounts where user_id=$1 and status='connected'`, [userId]))[0];
/** X trouble should never stop research or drafting. */
const trySync = (userId: string) => syncOwnPosts(userId).catch(e => console.warn('[sync]', (e as Error).message));

const pastPosts = async (userId: string) => (await results(userId)).slice(0, 100).map(r => ({ text: r.text.slice(0, 600), date: r.posted_at?.toISOString().slice(0, 10) ?? null, impressions: r.impressions, likes: r.likes, replies: r.replies, reposts: r.reposts }));

async function research(job: Job, u: User) {
  if (!u.product_url) throw new Friendly('Add your product link first.');
  await step(job, 'site');
  const site = await readSite(u.product_url);
  const x = await connected(u.id);
  if (x) { await step(job, 'posts'); await trySync(u.id); }
  await step(job, 'thinking');
  const answer = await askJson(u.id, PROMPT_A, {
    TODAY: local(new Date(), u.tz).date, USER_NOTES: u.user_notes || null, WEBSITE_TEXT: site.text, X_PROFILE: x ? { username: x.username, bio: x.bio } : null, PAST_POSTS: await pastPosts(u.id),
  }, profileSchema);
  const fresh = guard(answer as Profile, site.text.map(p => p.url));
  await tx(async q => {
    await q('select 1 from users where id=$1 for update', [u.id]);
    const [old] = await q('select data, removed from profiles where user_id=$1', [u.id]);
    const data = merge(old?.data ?? null, fresh, old?.removed ?? []);
    await q(`insert into profiles (user_id, data, news_pages) values ($1,$2::jsonb,$3::jsonb) on conflict (user_id) do update set data=excluded.data, news_pages=excluded.news_pages, updated_at=now()`,
      [u.id, JSON.stringify(data), JSON.stringify(site.newsPages)]);
    // Articles that exist today are old news. Later ones are picked up by the daily job.
    if (!old) for (const i of site.items) await q('insert into news_seen (user_id, url, title) values ($1,$2,$3) on conflict do nothing', [u.id, i.url, i.title]);
  });
  if (job.key.startsWith('start:')) {
    await enqueue(u.id, 'drafts', job.key);
    const now = local(new Date(), u.tz);
    await q(`insert into jobs (user_id, kind, key, status) values ($1,'drafts',$2,'done') on conflict do nothing`, [u.id, now.date]);
  }
}

async function freshNews(userId: string) {
  const [p] = await q('select news_pages from profiles where user_id=$1', [userId]);
  const out: { url: string; title: string; text: string }[] = [];
  for (const url of (p?.news_pages ?? []) as string[]) {
    try {
      const items = newsItems(await getPage(url));
      const seen = new Set((await q('select url from news_seen where user_id=$1', [userId])).map(r => r.url));
      for (const i of items.filter(i => !seen.has(i.url))) {
        await q('insert into news_seen (user_id, url, title) values ($1,$2,$3) on conflict do nothing', [userId, i.url, i.title]);
        if (out.length < 3) out.push({ ...i, text: (await getPage(i.url).catch(() => null))?.text.slice(0, 3000) ?? '' });
      }
    } catch (e) { console.warn('[news]', (e as Error).message); }
  }
  return out;
}

const s = (max: number) => z.string().nullish().transform(v => (v ?? '').slice(0, max));
const postSchema = z.object({ text: z.string().min(1), type: s(30), has_link: z.boolean().nullish(), media_idea: s(400), suggested_time: s(5), needs_review: z.boolean().nullish(), why: s(400) });
const draftsSchema = z.object({ learned: z.string().nullish(), posts: z.array(postSchema).min(1).max(10) });
type Draft = z.infer<typeof postSchema>;

/** The user's profile the way the writer sees it: short, and with what still needs checking. */
export const forWriter = (p: Profile) => Object.fromEntries([
  ...ONE.map(k => [k, p[k] && { value: p[k]!.value, needs_review: p[k]!.needs_review }]),
  ...MANY.map(k => [k, p[k].map(i => ({ value: i.value, needs_review: i.needs_review }))]),
]);

/** Drop every draft that breaks a rule. Returns the good ones and the reasons for the rest. */
export function sift(posts: Draft[], recent: string[]) {
  const good: (Draft & { has_link: boolean; needs_review: boolean })[] = [], bad: string[] = [];
  posts.forEach((p, i) => {
    const text = cleanText(p.text), hasLink = links(text).length > 0;
    const why = textProblem(text)
      ?? (hasLink && good.some(g => g.has_link) ? 'Only one post may have a link.' : null)
      ?? (findDuplicate(text, [...recent, ...good.map(g => g.text)]) ? 'Too close to another post.' : null);
    if (why) bad.push(`posts.${i}: ${why}`);
    else good.push({ ...p, text, has_link: hasLink, needs_review: !!p.needs_review || mustReview(text) });
  });
  return { good, bad };
}
export async function context(u: User) {
  const [p] = await q('select data from profiles where user_id=$1', [u.id]);
  if (!p) throw new Friendly('Finish your product profile first.');
  return { TODAY: local(new Date(), u.tz).date, TIME_ZONE: u.tz, USER_NOTES: u.user_notes || null, PROFILE: forWriter(p.data) };
}
const insertDraft = (q: typeof import('./db').q, userId: string, date: string, d: ReturnType<typeof sift>['good'][number]) =>
  q(`insert into posts (user_id, source, status, text, type, media_idea, why, suggested_time, needs_review, has_link, draft_date) values ($1,'ai','draft',$2,$3,$4,$5,$6,$7,$8,$9)`,
    [userId, d.text, d.type.toLowerCase(), d.media_idea, d.why, d.suggested_time, d.needs_review, d.has_link, date]);

async function drafts(job: Job, u: User) {
  const base = await context(u);
  await step(job, 'reading');
  if (await connected(u.id)) await trySync(u.id);
  const news = await freshNews(u.id);
  await step(job, 'writing');
  const all = await results(u.id), measured = all.filter(r => r.impressions != null || r.likes != null).slice(0, 60);
  const recent = await recentTexts(q, u.id);
  const avg = (k: 'impressions' | 'likes' | 'replies' | 'reposts') => { const v = measured.map(r => r[k]).filter(x => x != null) as number[]; return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
  const answer = await askJson(u.id, PROMPT_B, {
    ...base, NEWS: news.length ? news : 'Nothing new since yesterday. Use PROFILE.recent_news if it helps.',
    STATS: measured.length ? { average: { impressions: avg('impressions'), likes: avg('likes'), replies: avg('replies'), reposts: avg('reposts') }, posts: measured.map(r => ({ text: r.text.slice(0, 300), type: r.type || null, measured_after: r.kind, impressions: r.impressions, likes: r.likes, replies: r.replies, reposts: r.reposts, link_clicks: r.link_clicks, times_average: r.ratio && Math.round(r.ratio * 10) / 10 })) } : null,
    PAST_POSTS: recent.slice(0, 80).map(t => t.slice(0, 400)),
  }, draftsSchema, v => [...(v.posts.length < 4 ? ['posts: 4 posts are needed'] : []), ...sift(v.posts.slice(0, 4), recent).bad]);
  const { good } = sift(answer.posts.slice(0, 4), recent);
  if (!good.length) throw new Error('No draft passed the rules');
  const today = local(new Date(), u.tz).date;
  await tx(async q => {
    await q(`update posts set status='expired' where user_id=$1 and status='draft' and draft_date is distinct from $2`, [u.id, today]);
    for (const d of good) await insertDraft(q, u.id, today, d);
    if (answer.learned && measured.length) await q(`insert into notes (user_id, week, text) values ($1,$2,$3) on conflict (user_id, week) do update set text=excluded.text, updated_at=now()`, [u.id, weekOf(today), answer.learned.slice(0, 1500)]);
  });
  if (/^\d{4}-/.test(job.key) && u.verified) await sendEmail(u.email, 'Your drafts are ready', `Good morning. ${good.length} new drafts are waiting for you.\n\nRead, edit and approve them here:\n${env.appUrl}/today\n\nNothing is posted until you approve it.`).catch(e => console.error('[email]', e.message));
}

export async function rewrite(u: User, id: string, instruction: string) {
  const [p] = await q(`select text, type, suggested_time from posts where id=$1 and user_id=$2 and status='draft'`, [id, u.id]);
  if (!p) throw new Friendly('This draft can no longer be changed.');
  const others = (await q(`select text from posts where user_id=$1 and status='draft'`, [u.id])).map(r => r.text), recent = [...others, ...await recentTexts(q, u.id)];
  const answer = await askJson(u.id, PROMPT_B, { REQUEST: 'REWRITE', INSTRUCTION: instruction.slice(0, 500) || null, DRAFT: p, ...await context(u), PAST_POSTS: recent.slice(0, 40) }, draftsSchema, v => sift(v.posts.slice(0, 1), recent).bad);
  const [d] = sift(answer.posts.slice(0, 1), recent).good;
  if (!d) throw new Friendly('The new version was not good enough. Try again, or add a hint about what to change.');
  await q(`update posts set text=$2, type=$3, media_idea=$4, why=$5, needs_review=$6, has_link=$7 where id=$1 and status='draft'`, [id, d.text, d.type.toLowerCase(), d.media_idea, d.why, d.needs_review, d.has_link]);
}

export async function replyIdeas(u: User, theirPost: string) {
  const r = await askJson(u.id, PROMPT_B, { REQUEST: 'REPLY', REPLY: theirPost.slice(0, 4000), ...await context(u) }, z.object({ replies: z.array(z.string().min(1)).min(2) }),
    v => v.replies.slice(0, 2).flatMap((t, i) => [links(t).length ? `replies.${i}: no links` : '', cleanText(t).length > 280 ? `replies.${i}: too long` : ''].filter(Boolean)));
  const ok = r.replies.slice(0, 2).map(cleanText).filter(t => !links(t).length);
  if (!ok.length) throw new Friendly('No good reply came back. Try again.');
  return ok;
}

// ---- Running things ----

async function enqueueDaily() {
  for (const u of await q<{ id: string; tz: string; stale: boolean }>(`select u.id, u.tz, p.updated_at < now() - interval '6 days' as stale from users u join profiles p on p.user_id=u.id`)) {
    const now = local(new Date(), u.tz);
    if (u.stale && now.time >= '04:00') await enqueue(u.id, 'research', 'week:' + weekOf(now.date));
    if (now.time >= '06:00') await enqueue(u.id, 'drafts', now.date);
  }
}

async function runOne(): Promise<boolean> {
  const [job] = await q<Job>(`update jobs set status='running', started_at=now(), attempts=attempts+1, error=null where id = (
    select id from jobs where (status='queued' and run_after <= now()) or (status='running' and started_at < now() - interval '15 minutes' and attempts < 3)
    order by created_at limit 1 for update skip locked) returning *`);
  if (!job) return false;
  const [u] = await q<User>('select * from users where id=$1', [job.user_id]);
  try {
    await (job.kind === 'research' ? research : drafts)(job, u);
    await q(`update jobs set status='done' where id=$1`, [job.id]);
  } catch (e) {
    const friendly = e instanceof Friendly;
    if (!friendly) console.error(`[job ${job.kind}]`, (e as Error).message);
    const again = !friendly && job.attempts < 3;
    await q(`update jobs set status=$2, error=$3, run_after=now() + make_interval(secs => $4::int) where id=$1`,
      [job.id, again ? 'queued' : 'failed', friendly ? (e as Error).message : 'The AI did not give a usable answer. Please try again in a few minutes.', again ? 45 * job.attempts : 0]);
  }
  return true;
}
/** Work through waiting jobs, a few at a time, for up to `ms`. */
export async function runJobs(ms = 200_000) {
  const end = Date.now() + ms;
  await Promise.all([0, 1, 2].map(async () => { while (Date.now() < end && await runOne()); }));
}

const g = globalThis as unknown as { __ticking?: boolean };
/** Everything the clock triggers. Safe to call as often as you like, from any number of servers. */
export async function tick() {
  if (g.__ticking) return { skipped: true };
  g.__ticking = true;
  try {
    const posts = await publishDue(), stats = await readDueStats();
    await cleanImages();
    await q(`delete from email_links where expires_at < now()`);
    await q(`delete from sessions where expires_at < now()`);
    await q(`delete from login_attempts where at < now() - interval '1 day'`);
    await q(`delete from ai_calls where at < now() - interval '2 days'`);
    await q(`update jobs set status='failed', error='This took too long. Please try again.' where status='running' and attempts >= 3 and started_at < now() - interval '15 minutes'`);
    await enqueueDaily();
    // Not awaited together with posting: slow AI work must not hold up the next publish.
    return { posts, stats };
  } finally { g.__ticking = false; }
}
