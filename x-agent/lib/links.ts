// One-time email links: reset a password, or confirm an address. Only a hash is stored.
import { q } from './db';
import { sha256, token } from './crypto';
import { sendEmail } from './email';
import { env } from './env';
type Kind = 'reset' | 'verify';

async function make(userId: string, kind: Kind, hours: number) {
  const t = token();
  await q('delete from email_links where user_id=$1 and kind=$2', [userId, kind]);
  await q('insert into email_links (token_hash, user_id, kind, expires_at) values ($1,$2,$3, now() + make_interval(hours => $4::int))', [sha256(t), userId, kind, hours]);
  return `${env.appUrl}/${kind}?token=${t}`;
}
export async function sendReset(email: string) {
  const [u] = await q('select id, email from users where email=$1', [email]);
  if (u) await sendEmail(u.email, 'Set a new password', `Someone asked for a new password for your ${env.appName} account. Set it here within 1 hour:\n${await make(u.id, 'reset', 1)}\n\nIf this was not you, ignore this email. Your password has not changed.`);
}
export async function sendVerify(userId: string) {
  const [u] = await q('select email from users where id=$1 and not verified', [userId]);
  if (u) await sendEmail(u.email, 'Confirm your email', `Confirm that this is your address, so ${env.appName} can tell you when your drafts are ready:\n${await make(userId, 'verify', 72)}\n\nIf you did not sign up, ignore this email.`);
}
/** Uses the link up. Works once, even if clicked twice at the same moment. */
export const useLink = async (t: string, kind: Kind): Promise<string | null> =>
  (await q('delete from email_links where token_hash=$1 and kind=$2 and expires_at > now() returning user_id', [sha256(t), kind]))[0]?.user_id ?? null;
