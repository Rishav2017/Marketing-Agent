import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { q } from './db';
import { sha256, token } from './crypto';
import { env } from './env';

export type SessionUser = { id: string; email: string; tz: string; posts_per_day: number; product_url: string | null; user_notes: string; verified: boolean };
const NAME = 'sid', DAYS = 30;

export async function startSession(userId: string) {
  const t = token();
  await q(`insert into sessions (token_hash, user_id, expires_at) values ($1,$2, now() + make_interval(days => ${DAYS}))`, [sha256(t), userId]);
  (await cookies()).set(NAME, t, { httpOnly: true, sameSite: 'lax', secure: env.appUrl.startsWith('https://'), path: '/', maxAge: DAYS * 86400 });
}
export async function endSession() {
  const jar = await cookies(), t = jar.get(NAME)?.value;
  if (t) await q('delete from sessions where token_hash=$1', [sha256(t)]);
  jar.delete(NAME);
}
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  const t = (await cookies()).get(NAME)?.value;
  if (!t) return null;
  return (await q<SessionUser>(`select u.id, u.email, u.tz, u.posts_per_day, u.product_url, u.user_notes, u.verified from sessions s join users u on u.id=s.user_id where s.token_hash=$1 and s.expires_at > now()`, [sha256(t)]))[0] ?? null;
});
export async function requireUser() { return (await currentUser()) ?? redirect('/login'); }

export type XState = { username: string; status: 'connected' | 'reconnect' } | null;
export const xState = cache(async (userId: string): Promise<XState> => (await q('select username, status from x_accounts where user_id=$1', [userId]))[0] ?? null);
