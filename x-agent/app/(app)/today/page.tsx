import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DraftCard, PostByHand } from '@/components/draft';
import { ActionForm, Submit } from '@/components/form';
import { Progress } from '@/components/progress';
import { writeNow } from '@/lib/actions';
import { requireUser, xState } from '@/lib/auth';
import { q } from '@/lib/db';
import { imageUrl, manualBlock, SHOWN, type Shown } from '@/lib/posts';
import { local, niceTime } from '@/lib/time';
export const metadata = { title: 'Today' };
const clock = (t: string) => { const m = t.match(/^(\d\d?):(\d\d)$/); if (!m) return 'any time'; const h = +m[1]; return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`; };
export default async function Today() {
  const u = await requireUser(), x = await xState(u.id);
  if (!(await q('select 1 from profiles where user_id=$1', [u.id])).length) redirect('/start');
  const today = local(new Date(), u.tz).date;
  const posts = await q<Shown>(`select ${SHOWN} from posts where user_id=$1 and source='ai' and (status='draft' or (draft_date=$2 and status in ('approved','publishing','posted','failed','missed')))
    order by (status<>'draft'), coalesce(publish_at, posted_at), draft_date desc, nullif(suggested_time,'') nulls last, id`, [u.id, today]);
  const [job] = await q(`select status, error, created_at from jobs where user_id=$1 and kind='drafts' and (status<>'done' or attempts>0) order by created_at desc limit 1`, [u.id]);
  const busy = job && ['queued', 'running'].includes(job.status), left = posts.filter(p => p.status === 'draft').length;
  const blocks = new Map(await Promise.all(posts.filter(p => p.status === 'approved').map(async p => [p.id, await manualBlock(u.id, p, u)] as const)));
  return (
    <>
      <h1>{left ? `${left} draft${left === 1 ? '' : 's'} for you today` : busy ? 'Writing your drafts' : posts.length ? 'You are done for today' : 'No drafts yet'}</h1>
      {left > 0 && <p>{x?.status === 'connected' ? 'Approved posts go out on their own at the time shown.' : 'After you approve a post, you post it on X with one click.'}</p>}
      {busy && <Progress kind="drafts" />}
      {!busy && job?.status === 'failed' && <p className="msg bad" role="alert">{job.error}</p>}
      <ul className="plain drafts">{posts.map(p => <DraftCard key={p.id}
        d={{ id: p.id, text: p.text, type: p.type, status: p.status, suggested: clock(p.suggested_time), when: p.publish_at && niceTime(p.publish_at, u.tz), media: p.media_idea, why: p.why, review: p.needs_review, image: imageUrl(p), alt: p.alt ?? '' }}
        byHand={p.status === 'approved' && !x ? <PostByHand id={p.id} text={p.text} blocked={blocks.get(p.id) ?? null} image={imageUrl(p)} /> : null} />)}</ul>
      {!left && !busy && <div className="stack">
        <p>{posts.length ? <>New drafts arrive tomorrow morning. Your approved posts are in the <Link href="/queue">Queue</Link>.</> : 'New drafts arrive every morning.'}</p>
        <ActionForm action={writeNow} quiet><Submit className="btn quiet" busy="Starting">Write new drafts now</Submit></ActionForm>
      </div>}
    </>
  );
}
