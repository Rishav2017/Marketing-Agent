import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { encrypt, pkceChallenge, token } from '@/lib/crypto';
import { env } from '@/lib/env';
import { callbackUrl, SCOPES } from '@/lib/x';
export async function GET(req: Request) {
  const u = await requireUser();
  if (!env.xReady) redirect('/settings');
  const from = new URL(req.url).searchParams.get('from') === 'start' ? '/start' : '/settings';
  const state = token(), verifier = token(48);
  (await cookies()).set('xauth', encrypt(JSON.stringify({ state, verifier, from, user: u.id, until: Date.now() + 6e5 })), { httpOnly: true, sameSite: 'lax', secure: env.appUrl.startsWith('https://'), path: '/api/x', maxAge: 600 });
  redirect(`${env.xAuthorize}?${new URLSearchParams({ response_type: 'code', client_id: process.env.X_CLIENT_ID!, redirect_uri: callbackUrl(), scope: SCOPES, state, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256' })}`);
}
