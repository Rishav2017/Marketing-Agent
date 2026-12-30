// The official X API, and nothing else. There is deliberately no code here that
// can reply, like, follow, repost or message: createPost sends text and one picture.
import { q } from './db';
import { decrypt, encrypt } from './crypto';
import { env } from './env';

export const SCOPES = 'tweet.read tweet.write users.read offline.access media';
export const callbackUrl = () => env.appUrl + '/api/x/callback';

export class XError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}

async function tokenCall(path: string, body: Record<string, string>) {
  const res = await fetch(env.xApi + path, {
    method: 'POST', signal: AbortSignal.timeout(20_000), body: new URLSearchParams(body),
    headers: { authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(process.env.X_CLIENT_ID!)}:${encodeURIComponent(process.env.X_CLIENT_SECRET!)}`).toString('base64') },
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new XError(res.status, data.error_description || data.error || 'X refused the sign-in');
  return data;
}
export const exchangeCode = (code: string, verifier: string) =>
  tokenCall('/2/oauth2/token', { grant_type: 'authorization_code', code, redirect_uri: callbackUrl(), code_verifier: verifier });
export const revoke = (token: string) => tokenCall('/2/oauth2/revoke', { token });

export async function call(token: string, path: string, init: RequestInit = {}) {
  const res = await fetch(env.xApi + path, { ...init, signal: AbortSignal.timeout(20_000), headers: { ...init.headers, authorization: `Bearer ${token}` } });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const after = Number(res.headers.get('retry-after')) || Math.max(0, Number(res.headers.get('x-rate-limit-reset')) - Date.now() / 1000) || undefined;
    throw new XError(res.status, data.detail || data.errors?.[0]?.message || data.title || `X answered ${res.status}`, after);
  }
  return data;
}

type Account = { user_id: string; x_user_id: string; access_token: string; refresh_token: string | null; expires_at: Date; status: string };
/** A working access token. Only one caller refreshes at a time, because a refresh may replace the refresh token. */
export async function freshToken(userId: string): Promise<{ token: string; xUserId: string }> {
  for (let i = 0; i < 20; i++) {
    const [a] = await q<Account>('select * from x_accounts where user_id=$1', [userId]);
    if (!a || a.status !== 'connected') throw new XError(401, 'X is not connected');
    if (a.expires_at.getTime() > Date.now() + 120_000) return { token: decrypt(a.access_token), xUserId: a.x_user_id };
    const [mine] = await q<Account>(`update x_accounts set refresh_lock = now() + interval '40 seconds'
      where user_id=$1 and expires_at < now() + interval '125 seconds' and (refresh_lock is null or refresh_lock < now()) returning *`, [userId]);
    if (!mine) { await new Promise(r => setTimeout(r, 1000)); continue; }
    try {
      if (!mine.refresh_token) throw new XError(400, 'no refresh token');
      const t = await tokenCall('/2/oauth2/token', { grant_type: 'refresh_token', refresh_token: decrypt(mine.refresh_token) });
      await q(`update x_accounts set access_token=$2, refresh_token=$3, expires_at=now() + make_interval(secs => $4::int), refresh_lock=null where user_id=$1`,
        [userId, encrypt(t.access_token), t.refresh_token ? encrypt(t.refresh_token) : mine.refresh_token, Number(t.expires_in) || 7200]);
      return { token: t.access_token, xUserId: a.x_user_id };
    } catch (e) {
      const dead = e instanceof XError && [400, 401].includes(e.status);
      await q(`update x_accounts set refresh_lock=null, status = case when $2::boolean then 'reconnect' else status end where user_id=$1`, [userId, dead]);
      throw dead ? new XError(401, 'X is no longer connected') : e;
    }
  }
  throw new XError(503, 'Could not refresh the X sign-in');
}

export async function uploadImage(token: string, bytes: Uint8Array, type: string): Promise<string> {
  const form = new FormData();
  form.set('media', new Blob([new Uint8Array(bytes)], { type }), 'picture.' + type.split('/')[1]);
  form.set('media_category', 'tweet_image');
  const id = (await call(token, '/2/media/upload', { method: 'POST', body: form }))?.data?.id;
  if (!id) throw new XError(502, 'X did not confirm the picture');
  return String(id);
}
export const setAltText = (token: string, id: string, text: string) =>
  call(token, '/2/media/metadata', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, metadata: { alt_text: { text } } }) });

export async function createPost(token: string, text: string, idempotencyKey: string, mediaId: string | null = null): Promise<string> {
  const r = await call(token, '/2/tweets', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey }, body: JSON.stringify(mediaId ? { text, media: { media_ids: [mediaId] } } : { text }) });
  if (!r?.data?.id) throw new XError(502, 'X did not confirm the post');
  return String(r.data.id);
}

// The docs disagree on this name: the API reference says post.fields, the metrics guide tweet.fields.
let fieldsName = 'post.fields';
async function read(token: string, path: string, params: Record<string, string>, fields: string) {
  const go = (name: string) => call(token, `${path}?${new URLSearchParams({ ...params, [name]: fields })}`);
  try { return await go(fieldsName); } catch (e) {
    if (!(e instanceof XError && e.status === 400)) throw e;
    const other = fieldsName === 'post.fields' ? 'tweet.fields' : 'post.fields';
    const r = await go(other);
    fieldsName = other;
    return r;
  }
}

export const me = async (token: string) => (await call(token, '/2/users/me?user.fields=description')).data as { id: string; username: string; name: string; description?: string };

export type XPost = { id: string; text: string; created_at?: string; entities?: { urls?: { url: string; expanded_url?: string }[] }; public_metrics?: Record<string, number>; non_public_metrics?: Record<string, number> };
export async function ownPosts(token: string, xUserId: string, sinceId?: string): Promise<XPost[]> {
  const r = await read(token, `/2/users/${xUserId}/tweets`, { max_results: '100', exclude: 'replies,retweets', ...(sinceId ? { since_id: sinceId } : {}) }, 'created_at,entities,public_metrics');
  return r.data ?? [];
}
export async function metrics(token: string, ids: string[]): Promise<XPost[]> {
  const params = { ids: ids.join(',') };
  try { return (await read(token, '/2/tweets', params, 'public_metrics,non_public_metrics')).data ?? []; }
  catch (e) {
    if (!(e instanceof XError && [400, 403].includes(e.status))) throw e;
    return (await read(token, '/2/tweets', params, 'public_metrics')).data ?? [];
  }
}
