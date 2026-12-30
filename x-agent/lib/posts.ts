// Every change to a post's state goes through here, under a lock on its user,
// so two clicks or two servers cannot slip past the daily limits together.
import { q, tx, type Q } from './db';
import { Friendly } from './ai';
import { cleanText, findDuplicate, findSlot, GAP_MS, links, mustReview, slotProblem, textProblem, type Busy } from './rules';
import { mediaFor } from './images';
import { local } from './time';
import { createPost, freshToken, XError } from './x';

export type Post = {
  id: string; user_id: string; source: 'ai' | 'x' | 'paste'; status: string; text: string; type: string; media_idea: string; why: string; suggested_time: string;
  needs_review: boolean; has_link: boolean; approved_text: string | null; approved_at: Date | null; publish_at: Date | null; attempts: number; posted_at: Date | null;
  x_post_id: string | null; error: string | null; draft_date: string | null; created_at: Date;
};
/** For screens: posts plus the version and description of their picture, without the picture itself. */
export type Shown = Post & { img: string | null; alt: string | null };
export const SHOWN = `posts.*, (select extract(epoch from i.created_at)::bigint::text from post_images i where i.post_id=posts.id) img, (select i.alt from post_images i where i.post_id=posts.id) alt`;
export const imageUrl = (p: Shown) => p.img && `/api/image/${p.id}?v=${p.img}`;
type Limits = { tz: string; posts_per_day: number };

const lock = async (q: Q, userId: string) => {
  const [u] = await q<Limits>('select tz, posts_per_day from users where id=$1 for update', [userId]);
  if (!u) throw new Friendly('Account not found.');
  return u;
};
async function busy(q: Q, userId: string, except: string, sentOnly = false): Promise<Busy[]> {
  const rows = await q(`select case when status='posted' then posted_at when status='publishing' then claimed_at else publish_at end as at, has_link from posts
    where user_id=$1 and id<>$2 and (status = any($3::text[]) or (status='posted' and posted_at > now() - interval '3 days'))`,
    [userId, except, sentOnly ? ['publishing'] : ['publishing', 'approved']]);
  return rows.map(r => ({ at: r.at, hasLink: r.has_link }));
}
/** What this user posted in the last 90 days, plus what is already queued. */
export async function recentTexts(q: Q, userId: string, except?: string): Promise<string[]> {
  return (await q(`select text from posts where user_id=$1 and id is distinct from $2::uuid and (status in ('approved','publishing') or (status='posted' and coalesce(posted_at, created_at) > now() - interval '90 days'))
    order by coalesce(posted_at, created_at) desc`, [userId, except ?? null])).map(r => r.text);
}
const DUP = 'This is nearly the same as a post from the last 90 days. Change it first.';

export async function saveText(userId: string, id: string, raw: string) {
  const text = cleanText(raw), problem = textProblem(text);
  if (problem) throw new Friendly(problem);
  const r = await q(`update posts set text=$3, has_link=$4, needs_review=$5 where id=$2 and user_id=$1 and status='draft' returning id`, [userId, id, text, links(text).length > 0, mustReview(text)]);
  if (!r.length) throw new Friendly('This draft can no longer be edited.');
}

/** Approve a draft, or give a queued, missed or failed post a new time. Without a time, the first allowed slot is used. */
export async function approve(userId: string, id: string, at?: Date): Promise<Date> {
  return tx(async q => {
    const u = await lock(q, userId);
    const [p] = await q<Post>(`select * from posts where id=$1 and user_id=$2 and status in ('draft','approved','missed','failed') and source='ai'`, [id, userId]);
    if (!p) throw new Friendly('This post is no longer waiting for approval.');
    const text = cleanText(p.text), hasLink = links(text).length > 0, problem = textProblem(text);
    if (problem) throw new Friendly(problem);
    if (findDuplicate(text, await recentTexts(q, userId, id))) throw new Friendly(DUP);
    const taken = await busy(q, userId, id);
    if (at) {
      if (at.getTime() < Date.now()) throw new Friendly('That time has already passed.');
      const bad = slotProblem(at, hasLink, taken, u.tz, u.posts_per_day);
      if (bad) throw new Friendly(bad);
    }
    const slot = at ?? findSlot(new Date(), p.suggested_time, hasLink, taken, u.tz, u.posts_per_day);
    if (!slot) throw new Friendly('Your queue is full for the next 30 days.');
    await q(`update posts set status='approved', text=$2, approved_text=$2, approved_at=now(), has_link=$3, publish_at=$4::timestamptz, attempts=0, error=null where id=$1`, [id, text, hasLink, slot]);
    return slot;
  });
}

/** Swap times with the post before or after it in the queue. */
export async function move(userId: string, id: string, dir: -1 | 1) {
  await tx(async q => {
    const u = await lock(q, userId);
    const list = await q<Post>(`select * from posts where user_id=$1 and status='approved' order by publish_at`, [userId]);
    const i = list.findIndex(p => p.id === id), a = list[i], b = list[i + dir];
    if (!a || !b) return;
    const others = (await busy(q, userId, a.id)).filter(x => x.at.getTime() !== b.publish_at!.getTime());
    const bad = slotProblem(b.publish_at!, a.has_link, others, u.tz, u.posts_per_day)
      ?? slotProblem(a.publish_at!, b.has_link, [...others, { at: b.publish_at!, hasLink: a.has_link }], u.tz, u.posts_per_day);
    if (bad) throw new Friendly('These two cannot swap. ' + bad);
    await q('update posts set publish_at=$2::timestamptz where id=$1', [a.id, b.publish_at]);
    await q('update posts set publish_at=$2::timestamptz where id=$1', [b.id, a.publish_at]);
  });
}

export async function setStatus(userId: string, id: string, from: string[], to: 'skipped' | 'cancelled') {
  const r = await q(`update posts set status=$4 where id=$2 and user_id=$1 and status = any($3::text[]) returning id`, [userId, id, from, to]);
  if (!r.length) throw new Friendly('This post has already moved on. Reload the page.');
}

/** Why this post should not be posted by hand right now, if there is a reason. */
export async function manualBlock(userId: string, p: Post, u: Limits) {
  return slotProblem(new Date(), p.has_link, await busy(q, userId, p.id, true), u.tz, u.posts_per_day);
}
export async function markPosted(userId: string, id: string, xPostId: string | null) {
  const r = await q(`update posts set status='posted', posted_at=now(), x_post_id=$3, error=null where id=$2 and user_id=$1 and status='approved'
    and not exists (select 1 from x_accounts a where a.user_id=$1 and a.status='connected') returning id`, [userId, id, xPostId]);
  if (!r.length) throw new Friendly('This post is not waiting to be posted by hand.');
}

// ---- Scheduled posting (connected mode) ----

export async function publishDue() {
  // Never send something hours late as a surprise. The user picks a new time instead.
  await q(`update posts p set status='missed' from x_accounts a where a.user_id=p.user_id and p.status='approved' and p.publish_at < now() - interval '12 hours'`);
  // A server that stopped mid-send leaves a post here. The same idempotency key makes the retry safe.
  await q(`update posts set status = case when attempts < 3 then 'approved' else 'failed' end, error = case when attempts < 3 then null else $1 end
    where status='publishing' and claimed_at < now() - interval '10 minutes'`, [UNSURE]);
  const due = await q<{ id: string; user_id: string }>(`select p.id, p.user_id from posts p join x_accounts a on a.user_id=p.user_id and a.status='connected'
    where p.status='approved' and p.publish_at <= now() order by p.publish_at limit 200`);
  for (const d of due) await publishOne(d.user_id, d.id).catch(e => console.error('[publish]', d.id, (e as Error).message));
  return due.length;
}
const UNSURE = 'X did not confirm this post. Check your X profile before you try again.';

async function publishOne(userId: string, id: string) {
  const claimed = await tx(async q => {
    const u = await lock(q, userId);
    const [p] = await q<Post>(`select * from posts where id=$1 and status='approved' and publish_at <= now() and approved_at is not null and approved_text = text`, [id]);
    if (!p) return null;
    const problem = textProblem(p.text) ?? (findDuplicate(p.text, await recentTexts(q, userId, id)) ? DUP : null);
    if (problem) { await q(`update posts set status='failed', error=$2 where id=$1`, [id, problem]); return null; }
    const sent = await busy(q, userId, id, true), now = new Date();
    if (slotProblem(now, p.has_link, sent, u.tz, u.posts_per_day)) {
      const last = Math.max(0, ...sent.map(s => s.at.getTime()));
      const soon = new Date(Math.max(last + GAP_MS, now.getTime() + 6e4));
      // Only too close: wait for the gap. Otherwise the day is full: take the next free slot.
      const next = slotProblem(soon, p.has_link, sent, u.tz, u.posts_per_day) ? findSlot(now, local(p.publish_at!, u.tz).time, p.has_link, await busy(q, userId, id), u.tz, u.posts_per_day) : soon;
      await q(`update posts set publish_at=$2::timestamptz, status=case when $2::timestamptz is null then 'missed' else status end where id=$1`, [id, next]);
      return null;
    }
    const [c] = await q<Post>(`update posts set status='publishing', claimed_at=now(), attempts=attempts+1 where id=$1 returning *`, [id]);
    return c;
  });
  if (!claimed) return;
  let xId: string;
  try {
    const { token } = await freshToken(userId);
    xId = await createPost(token, claimed.text, `${id}-${claimed.approved_at!.getTime()}`, await mediaFor(token, id));
  } catch (e) {
    const s = e instanceof XError ? e.status : 0, msg = (e as Error).message;
    const back = (secs: number, keepAttempt: boolean) => q(`update posts set status='approved', publish_at = greatest(publish_at, now() + make_interval(secs => $2::int)), attempts = attempts - $3::int, error=$4 where id=$1`,
      [id, Math.ceil(secs), keepAttempt ? 0 : 1, null]);
    if (s === 401) {
      await q(`update x_accounts set status='reconnect' where user_id=$1`, [userId]);
      return void await back(0, false);
    }
    if (s === 429) return void await back(Math.max(e instanceof XError && e.retryAfter || 0, 900), false);
    if (s >= 400 && s < 500) return void await q(`update posts set status='failed', error=$2 where id=$1`, [id, `X refused this post: ${msg}`]);
    if (claimed.attempts < 3) return void await back(120, true);
    return void await q(`update posts set status='failed', error=$2 where id=$1`, [id, UNSURE]);
  }
  await tx(async q => {
    await q(`delete from posts where user_id=$1 and x_post_id=$2 and id<>$3`, [userId, xId, id]);
    await q(`update posts set status='posted', posted_at=now(), x_post_id=$2, error=null where id=$1`, [id, xId]);
  });
}
