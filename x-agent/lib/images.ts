import { q, tx } from './db';
import { Friendly } from './ai';
import { setAltText, uploadImage, XError } from './x';

export const MAX_IMAGE = 4_000_000; // X allows 5 MB; some hosts stop uploads at 4.5 MB
/** The real type, read from the file itself and not from its name. */
export function imageType(b: Uint8Array): string | null {
  const s = (from: number, to: number) => Buffer.from(b.subarray(from, to)).toString('latin1');
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (s(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp';
  return null;
}
/** A picture can only change while the post is a draft, so what was approved is what goes out. */
export async function saveImage(userId: string, postId: string, bytes: Uint8Array, alt: string) {
  if (!bytes.length) throw new Friendly('Choose a picture first.');
  if (bytes.length > MAX_IMAGE) throw new Friendly('That picture is too big. The limit is 4 MB.');
  const type = imageType(bytes);
  if (!type) throw new Friendly('Use a JPG, PNG or WebP picture.');
  const r = await q(`insert into post_images (post_id, bytes, type, alt) select id, $3::bytea, $4, $5 from posts where id=$2 and user_id=$1 and status='draft'
    on conflict (post_id) do update set bytes=excluded.bytes, type=excluded.type, alt=excluded.alt, x_media_id=null, uploaded_at=null, created_at=now() returning post_id`, [userId, postId, Buffer.from(bytes), type, alt.slice(0, 1000)]);
  if (!r.length) throw new Friendly('This draft can no longer be changed.');
}
export async function removeImage(userId: string, postId: string) {
  await tx(async q => {
    const [p] = await q(`select id from posts where id=$1 and user_id=$2 and status in ('draft','failed','missed') for update`, [postId, userId]);
    if (!p) throw new Friendly('This picture can no longer be removed. Cancel the post instead.');
    await q('delete from post_images where post_id=$1', [postId]);
  });
}
/** The X id of a post's picture, uploading it if needed. Retries reuse the id, so they repeat the exact same request. */
export async function mediaFor(token: string, postId: string): Promise<string | null> {
  const [i] = await q(`select type, alt, x_media_id, uploaded_at > now() - interval '12 hours' as fresh from post_images where post_id=$1`, [postId]);
  if (!i) return null;
  if (i.x_media_id && i.fresh) return i.x_media_id;
  const [{ bytes }] = await q('select bytes from post_images where post_id=$1', [postId]);
  let id: string;
  try { id = await uploadImage(token, bytes, i.type); }
  catch (e) {
    if (e instanceof XError && e.status === 403) throw new XError(403, 'it does not let us add pictures yet. In Settings, disconnect X and connect it again, or remove the picture.');
    throw e;
  }
  if (i.alt) await setAltText(token, id, i.alt).catch(e => console.warn('[alt text]', e.message));
  await q('update post_images set x_media_id=$2, uploaded_at=now() where post_id=$1', [postId, id]);
  return id;
}
/** Pictures of finished posts are not needed any more. */
export const cleanImages = () => q(`delete from post_images i using posts p where p.id=i.post_id and (p.status in ('skipped','cancelled','expired') or (p.status='posted' and p.posted_at < now() - interval '7 days'))`);
