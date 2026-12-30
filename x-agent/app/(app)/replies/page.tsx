import { redirect } from 'next/navigation';
import { ReplyTool } from '@/components/misc';
import { requireUser } from '@/lib/auth';
import { q } from '@/lib/db';
export const metadata = { title: 'Reply ideas' };
export default async function Replies() {
  const u = await requireUser();
  if (!(await q('select 1 from profiles where user_id=$1', [u.id])).length) redirect('/start');
  return <><h1>Reply ideas</h1><p>Paste a post you want to answer and get two angles. You write and send the reply yourself on X. This app never sends replies.</p><ReplyTool /></>;
}
