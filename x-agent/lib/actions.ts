'use server';
import { after } from 'next/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { Friendly } from './ai';
import { endSession, requireUser, startSession, type SessionUser } from './auth';
import { checkPassword, decrypt, hashPassword, sha256, token } from './crypto';
import { q, tx, type Q } from './db';
import { removeImage, saveImage } from './images';
import { sendReset, sendVerify, useLink } from './links';
import { enqueue, replyIdeas, rewrite, runJobs } from './jobs';
import { approve, markPosted, move, saveText, setStatus } from './posts';
import { LABEL, MANY, ONE, removedKey, same, type Item, type Key, type Profile } from './profile';
import { cleanText, links } from './rules';
import { normalizeUrl } from './site';
import { isTz, niceTime, toUtc } from './time';
import { revoke } from './x';

export type State = { error?: string; ok?: string; replies?: string[]; postUrl?: string; key?: string } | null;
const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const isId = (s: string) => /^[0-9a-f-]{36}$/i.test(s);
const id = (f: FormData) => { const v = str(f, 'id'); if (!isId(v)) throw new Friendly('Reload the page and try again.'); return v; };

async function run(fn: (u: SessionUser) => Promise<State | void>): Promise<State> {
  const u = await requireUser();
  try {
    const r = await fn(u);
    revalidatePath('/', 'layout');
    return r ?? { ok: '' };
  } catch (e) {
    if (e instanceof Friendly) return { error: e.message };
    if (typeof (e as any)?.digest === 'string') throw e; // Next.js redirects
    console.error('[action]', (e as Error).message);
    return { error: 'Something went wrong. Please try again.' };
  }
}

// ---- Account ----
export async function signUp(_: State, f: FormData): Promise<State> {
  const email = str(f, 'email').toLowerCase(), pw = String(f.get('password') ?? ''), tz = str(f, 'tz');
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) return { error: 'Enter a valid email address.' };
  if (pw.length < 10 || pw.length > 200) return { error: 'Use a password with at least 10 characters.' };
  const [u] = await q('insert into users (email, password_hash, tz) values ($1,$2,$3) on conflict (email) do nothing returning id', [email, await hashPassword(pw), isTz(tz) && tz ? tz : 'UTC']);
  if (!u) return { error: 'There is already an account with this email. Log in instead.' };
  after(() => sendVerify(u.id).catch(e => console.error('[email]', e.message)));
  await startSession(u.id);
  redirect('/start');
}
const NOBODY = '00000000000000000000000000000000:' + '0'.repeat(128);
export async function logIn(_: State, f: FormData): Promise<State> {
  const email = str(f, 'email').toLowerCase().slice(0, 254), pw = String(f.get('password') ?? '').slice(0, 200);
  const [n] = await q(`select count(*)::int n from login_attempts where email=$1 and at > now() - interval '15 minutes'`, [email]);
  if (n.n >= 10) return { error: 'Too many tries. Wait 15 minutes and try again.' };
  const [u] = await q('select id, password_hash from users where email=$1', [email]);
  if (!(await checkPassword(pw, u?.password_hash ?? NOBODY)) || !u) {
    await q('insert into login_attempts (email) values ($1)', [email]);
    return { error: 'That email and password do not match.' };
  }
  await startSession(u.id);
  redirect('/today');
}
/** At most 3 emails an hour to one address. Says yes for unknown addresses too, so nobody can test who has an account. */
async function mayEmail(key: string) {
  const [n] = await q(`select count(*)::int n from login_attempts where email=$1 and at > now() - interval '1 hour'`, [key]);
  if (n.n >= 3) return false;
  await q('insert into login_attempts (email) values ($1)', [key]);
  return true;
}
export async function askReset(_: State, f: FormData): Promise<State> {
  const email = str(f, 'email').toLowerCase().slice(0, 254);
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'Enter a valid email address.' };
  if (await mayEmail('reset:' + email)) after(() => sendReset(email).catch(e => console.error('[email]', e.message)));
  return { ok: 'If there is an account with that email, a link is on its way. It works for 1 hour.' };
}
export async function resetPassword(_: State, f: FormData): Promise<State> {
  const pw = String(f.get('password') ?? '');
  if (pw.length < 10 || pw.length > 200) return { error: 'Use a password with at least 10 characters.' };
  const hash = await hashPassword(pw), userId = await useLink(str(f, 'token'), 'reset');
  if (!userId) return { error: 'This link has expired or was already used. Ask for a new one.' };
  const [u] = await q('update users set password_hash=$2, verified=true where id=$1 returning email', [userId, hash]);
  await q('delete from sessions where user_id=$1', [userId]);
  await q('delete from login_attempts where email=$1', [u.email]);
  await startSession(userId);
  redirect('/today');
}
export async function confirmEmail(_: State, f: FormData): Promise<State> {
  const userId = await useLink(str(f, 'token'), 'verify');
  if (!userId) return { error: 'This link has expired or was already used. You can get a new one in Settings.' };
  await q('update users set verified=true where id=$1', [userId]);
  return { ok: 'Thank you. Your email is confirmed.' };
}
export async function resendVerify(_: State, _f: FormData) {
  return run(async u => {
    if (!await mayEmail('verify:' + u.email)) throw new Friendly('We already sent a few. Check your spam folder, or try again in an hour.');
    await sendVerify(u.id);
    return { ok: 'Sent. Check your inbox.' };
  });
}
export async function logOut() { await endSession(); redirect('/'); }

const MAX_KEYS = 10;
export async function createKey(_: State, f: FormData) {
  return run(async u => {
    const name = str(f, 'name').slice(0, 60);
    if (!name) throw new Friendly('Give the key a name, like the tool that will use it.');
    const [n] = await q('select count(*)::int n from api_keys where user_id=$1', [u.id]);
    if (n.n >= MAX_KEYS) throw new Friendly('Remove a key you no longer use first.');
    const key = 'xa_' + token();
    await q('insert into api_keys (user_id, name, key_hash) values ($1,$2,$3)', [u.id, name, sha256(key)]);
    return { key };
  });
}
export async function removeKey(_: State, f: FormData) { return run(async u => { await q('delete from api_keys where id=$1 and user_id=$2', [id(f), u.id]); }); }

async function dropX(userId: string) {
  const [a] = await q('delete from x_accounts where user_id=$1 returning access_token, refresh_token', [userId]);
  if (a) for (const t of [a.refresh_token, a.access_token]) if (t) await Promise.resolve().then(() => revoke(decrypt(t))).catch(e => console.warn('[x revoke]', e.message));
}
export async function disconnectX(_: State, _f: FormData) { return run(async u => { await dropX(u.id); return { ok: 'X is disconnected.' }; }); }
export async function deleteEverything(_: State, f: FormData) {
  return run(async u => {
    if (str(f, 'sure').toLowerCase() !== 'delete') throw new Friendly('Type the word delete to confirm.');
    await dropX(u.id);
    await endSession();
    await q('delete from users where id=$1', [u.id]);
    await q('delete from login_attempts where email=$1', [u.email]);
    redirect('/?deleted=1');
  });
}
export async function saveSettings(_: State, f: FormData) {
  return run(async u => {
    const tz = str(f, 'tz'), n = Number(str(f, 'posts_per_day'));
    if (!tz || !isTz(tz)) throw new Friendly('Pick a time zone from the list.');
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new Friendly('Choose between 1 and 5 posts a day.');
    await q('update users set tz=$2, posts_per_day=$3 where id=$1', [u.id, tz, n]);
    return { ok: 'Saved.' };
  });
}

// ---- Product ----
const work = () => after(() => runJobs());
export async function startResearch(_: State, f: FormData) {
  return run(async u => {
    const url = normalizeUrl(str(f, 'url')).href;
    if (u.product_url && u.product_url !== url) await tx(async q => {
      await q('delete from profiles where user_id=$1', [u.id]);
      await q('delete from news_seen where user_id=$1', [u.id]);
    });
    await q('update users set product_url=$2 where id=$1', [u.id, url]);
    await queueResearch(u.id);
    redirect('/start');
  });
}
async function queueResearch(userId: string) {
  const [busy] = await q(`select 1 from jobs where user_id=$1 and kind='research' and status in ('queued','running')`, [userId]);
  if (!busy) {
    const [p] = await q('select 1 from profiles where user_id=$1', [userId]);
    await enqueue(userId, 'research', (p ? 'again:' : 'start:') + token(9));
  }
  work();
}
export async function researchAgain(_: State, _f: FormData) { return run(async u => { await queueResearch(u.id); return { ok: 'Reading your sources again. This takes a minute or two.' }; }); }
export async function saveNotes(_: State, f: FormData) {
  return run(async u => { await q('update users set user_notes=$2 where id=$1', [u.id, str(f, 'notes').slice(0, 5000)]); return { ok: 'Saved. New drafts will follow this.' }; });
}

async function editProfile(userId: string, fn: (p: Profile, removed: string[], q: Q) => void) {
  await tx(async q => {
    const [r] = await q('select data, removed from profiles where user_id=$1 for update', [userId]);
    if (!r) throw new Friendly('Your profile is not ready yet.');
    const removed = r.removed as string[];
    fn(r.data, removed, q);
    await q('update profiles set data=$2::jsonb, removed=$3::jsonb where user_id=$1', [userId, JSON.stringify(r.data), JSON.stringify(removed.slice(-300))]);
  });
}
const keyOf = (f: FormData) => { const k = str(f, 'key') as Key; if (!Object.hasOwn(LABEL, k)) throw new Friendly('Reload the page and try again.'); return k; };
const isMany = (k: Key): k is (typeof MANY)[number] => (MANY as readonly string[]).includes(k);
type OneKey = (typeof ONE)[number];
/** op: confirm, save (edit or add) or remove. `was` is the text the user saw, so a refresh in between cannot hit the wrong item. */
export async function changeItem(_: State, f: FormData) {
  return run(async u => {
    const k = keyOf(f), op = str(f, 'op'), was = str(f, 'was'), value = str(f, 'value').slice(0, 1500);
    if (op === 'save' && !value) throw new Friendly('Write something first, or remove the item.');
    await editProfile(u.id, (p, removed) => {
      const list: (Item | null)[] = isMany(k) ? p[k] : [p[k as OneKey]];
      const i = was ? list.findIndex(x => x && same(x.value, was)) : -1;
      if (was && i < 0) throw new Friendly('This item has changed. Reload the page.');
      let next: Item | null = null;
      if (op === 'confirm') next = { ...list[i]!, needs_review: false, by: list[i]!.by ?? 'confirmed' };
      else if (op === 'save') { next = { value, source: 'You', needs_review: false, by: 'edited' }; if (was && !same(was, value)) removed.push(removedKey(k, was)); }
      else if (op === 'remove' && was) removed.push(removedKey(k, was));
      else throw new Friendly('Reload the page and try again.');
      if (!isMany(k)) p[k as OneKey] = next;
      else if (i < 0) { if (p[k].length >= 30) throw new Friendly('That list is full.'); p[k].push(next!); }
      else if (next) p[k][i] = next;
      else p[k].splice(i, 1);
    });
  });
}

// ---- Drafts and queue ----
export async function writeNow(_: State, _f: FormData) {
  return run(async u => {
    const [busy] = await q(`select 1 from jobs where user_id=$1 and kind='drafts' and status in ('queued','running')`, [u.id]);
    if (!busy) await enqueue(u.id, 'drafts', 'now:' + token(9));
    work();
  });
}
export async function editDraft(_: State, f: FormData) { return run(async u => { await saveText(u.id, id(f), str(f, 'text')); return { ok: 'Saved.' }; }); }
export async function approveDraft(_: State, f: FormData) { return run(async u => ({ ok: `Approved for ${niceTime(await approve(u.id, id(f)), u.tz)}.` })); }
export async function addImage(_: State, f: FormData) {
  return run(async u => {
    const file = f.get('image');
    if (!(file instanceof File)) throw new Friendly('Choose a picture first.');
    await saveImage(u.id, id(f), new Uint8Array(await file.arrayBuffer()), str(f, 'alt'));
  });
}
export async function dropImage(_: State, f: FormData) { return run(u => removeImage(u.id, id(f))); }
export async function skipDraft(_: State, f: FormData) { return run(u => setStatus(u.id, id(f), ['draft'], 'skipped')); }
export async function rewriteDraft(_: State, f: FormData) { return run(async u => { await rewrite(u, id(f), str(f, 'instruction')); return { ok: 'Here is a new version.' }; }); }
export async function reschedule(_: State, f: FormData) {
  return run(async u => {
    const m = str(f, 'when').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    if (!m) throw new Friendly('Pick a date and time.');
    return { ok: `Moved to ${niceTime(await approve(u.id, id(f), toUtc(m[1], m[2], u.tz)), u.tz)}.` };
  });
}
export async function movePost(_: State, f: FormData) { return run(u => move(u.id, id(f), str(f, 'dir') === 'up' ? -1 : 1)); }
export async function cancelPost(_: State, f: FormData) { return run(u => setStatus(u.id, id(f), ['approved', 'missed', 'failed'], 'cancelled')); }
const X_LINK = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status\/(\d{5,20})(?:[/?#].*)?$/;
export async function iPostedIt(_: State, f: FormData) {
  return run(async u => { await markPosted(u.id, id(f), null); return { ok: 'Marked as posted. Add its numbers in Results tomorrow.' }; });
}

// ---- Results ----
export async function pastePosts(_: State, f: FormData) {
  return run(async u => {
    const list = str(f, 'posts').split(/\n\s*---+\s*\n|\n\s*\n\s*\n/).map(t => t.trim()).filter(Boolean).slice(0, 100);
    if (!list.length) throw new Friendly('Paste at least one post.');
    let n = 0;
    for (const raw of list) {
      const text = cleanText(raw).slice(0, 4000);
      if (!text) continue;
      n += (await q(`insert into posts (user_id, source, status, text, has_link) select $1,'paste','posted',$2,$3 where not exists (select 1 from posts where user_id=$1 and text=$2 and status='posted') returning id`, [u.id, text, links(text).length > 0])).length;
    }
    return { ok: n ? `Added ${n} post${n === 1 ? '' : 's'}. Use "Read my sources again" on the Product page to learn your voice from them.` : 'Those posts were already here.' };
  });
}
export async function saveStats(_: State, f: FormData) {
  return run(async u => {
    const v = ['impressions', 'likes', 'replies', 'reposts', 'bookmarks'].map(k => { const t = str(f, k).replace(/[,\s]/g, ''); if (!t) return null; if (!/^\d{1,9}$/.test(t)) throw new Friendly('Use whole numbers only.'); return Number(t); });
    if (v.every(x => x === null)) throw new Friendly('Type at least one number.');
    const r = await q(`insert into post_stats (post_id, kind, impressions, likes, replies, reposts, bookmarks) select id,'manual',$3::int,$4::int,$5::int,$6::int,$7::int from posts where id=$2 and user_id=$1 and status='posted'
      on conflict (post_id, kind) do update set impressions=excluded.impressions, likes=excluded.likes, replies=excluded.replies, reposts=excluded.reposts, bookmarks=excluded.bookmarks, read_at=now() returning post_id`, [u.id, id(f), ...v]);
    if (!r.length) throw new Friendly('Reload the page and try again.');
    return { ok: 'Saved.' };
  });
}

// ---- Replies ----
export async function getReplies(_: State, f: FormData) {
  return run(async u => {
    const text = str(f, 'post'), url = str(f, 'url');
    if (text.length < 5) throw new Friendly('Paste the text of the post you want to answer.');
    if (url && !X_LINK.test(url)) throw new Friendly('That is not a link to a post on X. It should look like https://x.com/name/status/123.');
    return { replies: await replyIdeas(u, text), postUrl: url || undefined };
  });
}
