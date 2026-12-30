import { after } from 'next/server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { decrypt, encrypt, safeEqual } from '@/lib/crypto';
import { q } from '@/lib/db';
import { env } from '@/lib/env';
import { syncOwnPosts } from '@/lib/stats';
import { exchangeCode, me } from '@/lib/x';

export async function GET(req: Request) {
  const u = await requireUser(), p = new URL(req.url).searchParams, jar = await cookies();
  let saved: { state: string; verifier: string; from: string; user: string; until: number } | null = null;
  try { saved = JSON.parse(decrypt(jar.get('xauth')?.value ?? '')); } catch {}
  jar.delete({ name: 'xauth', path: '/api/x' });
  const back = saved?.from === '/start' ? '/start' : '/settings';
  const to = (x: string) => redirect(`${env.appUrl}${back}?x=${x}`);
  if (!saved || saved.user !== u.id || saved.until < Date.now() || !safeEqual(p.get('state') ?? '', saved.state)) return to('expired');
  const code = p.get('code');
  if (!code) return to('denied');
  let result = 'connected';
  try {
    const t = await exchangeCode(code, saved.verifier); // the code only lives 30 seconds
    const who = await me(t.access_token);
    const [other] = await q('select 1 from x_accounts where x_user_id=$1 and user_id<>$2', [who.id, u.id]);
    if (other) result = 'taken';
    else {
      await q(`insert into x_accounts (user_id, x_user_id, username, bio, access_token, refresh_token, expires_at) values ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7::int))
        on conflict (user_id) do update set x_user_id=excluded.x_user_id, username=excluded.username, bio=excluded.bio, access_token=excluded.access_token, refresh_token=excluded.refresh_token, expires_at=excluded.expires_at, status='connected', refresh_lock=null`,
        [u.id, who.id, who.username, who.description ?? '', encrypt(t.access_token), t.refresh_token ? encrypt(t.refresh_token) : null, Number(t.expires_in) || 7200]);
      // Posts whose time passed while X was not connected may already have gone out by hand.
      await q(`update posts set status='missed' where user_id=$1 and status='approved' and publish_at < now()`, [u.id]);
      after(() => syncOwnPosts(u.id).catch(e => console.warn('[sync]', e.message)));
    }
  } catch (e) { console.error('[x connect]', (e as Error).message); result = 'failed'; }
  return to(result);
}
