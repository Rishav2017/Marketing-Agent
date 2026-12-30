import { currentUser } from '@/lib/auth';
import { q } from '@/lib/db';
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser(), { id } = await params;
  const [i] = u && /^[0-9a-f-]{36}$/i.test(id) ? await q('select i.bytes, i.type from post_images i join posts p on p.id=i.post_id where p.id=$1 and p.user_id=$2', [id, u.id]) : [];
  if (!i) return new Response('Not found', { status: 404 });
  return new Response(i.bytes, { headers: { 'content-type': i.type, 'cache-control': 'private, no-cache', 'content-disposition': `inline; filename="post.${i.type.split('/')[1]}"` } });
}
