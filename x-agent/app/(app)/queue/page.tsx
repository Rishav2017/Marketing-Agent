import Link from 'next/link';
import { Picture, PostByHand } from '@/components/draft';
import { ActionForm, Submit } from '@/components/form';
import { cancelPost, movePost, reschedule } from '@/lib/actions';
import { requireUser, xState } from '@/lib/auth';
import { q } from '@/lib/db';
import { imageUrl, manualBlock, SHOWN, type Post, type Shown } from '@/lib/posts';
import { local, niceTime } from '@/lib/time';
export const metadata = { title: 'Queue' };
export default async function Queue() {
  const u = await requireUser(), x = await xState(u.id);
  const all = await q<Shown>(`select ${SHOWN} from posts where user_id=$1 and source='ai' and status in ('approved','publishing','failed','missed') order by publish_at`, [u.id]);
  const stuck = all.filter(p => ['failed', 'missed'].includes(p.status)), queue = all.filter(p => !stuck.includes(p));
  const blocks = await Promise.all(queue.map(p => x ? null : manualBlock(u.id, p, u)));
  const now = new Date();
  const When = ({ p, label }: { p: Post; label: string }) => { const d = p.publish_at && p.publish_at > now ? p.publish_at : new Date(now.getTime() + 36e5), l = local(d, u.tz); return (
    <details><summary className="btn quiet small">{label}</summary>
      <ActionForm action={reschedule} className="join"><input type="hidden" name="id" value={p.id} /><input aria-label="New time" type="datetime-local" name="when" required defaultValue={`${l.date}T${l.time}`} /><Submit busy="Saving">Set time</Submit></ActionForm></details>); };
  const Cancel = ({ p, label = 'Cancel post' }: { p: Post; label?: string }) => <ActionForm action={cancelPost}><input type="hidden" name="id" value={p.id} /><Submit className="btn quiet small danger">{label}</Submit></ActionForm>;
  return (
    <>
      <h1>Queue</h1>
      <p>Times are in {u.tz.replace(/_/g, ' ')}. {x?.status === 'connected' ? `Posts go out as @${x.username}.` : 'Open each post on X when its time comes.'}</p>
      {stuck.length > 0 && <section><h2>Needs your attention</h2><ul className="plain">{stuck.map(p => <li key={p.id} className="draft">
        <p className="msg warn">{p.status === 'missed' ? `The time for this post has passed (${niceTime(p.publish_at!, u.tz)}). Pick a new one if it has not been posted.` : p.error}</p>
        <p className="post">{p.text}</p>{p.img && <Picture id={p.id} src={imageUrl(p)!} alt={p.alt ?? ''} removable />}<div className="row"><When p={p} label="Pick a new time" /><Cancel p={p} label="Remove" /></div></li>)}</ul></section>}
      {queue.length ? <ol className="plain queue">{queue.map((p, i) => <li key={p.id}>
        <time dateTime={p.publish_at!.toISOString()}>{p.status === 'publishing' ? 'Posting now' : niceTime(p.publish_at!, u.tz)}{p.publish_at! < now && p.status === 'approved' && <small>{x ? 'Due, waiting for its turn' : 'Time to post'}</small>}</time>
        <div><p className="post">{p.text}</p>{p.img && <Picture id={p.id} src={imageUrl(p)!} alt={p.alt ?? ''} />}
          {p.status === 'approved' && <>
            {!x && <PostByHand id={p.id} text={p.text} blocked={blocks[i]} image={imageUrl(p)} />}
            <div className="row">
              <ActionForm action={movePost} className="row tight"><input type="hidden" name="id" value={p.id} />
                <Submit name="dir" value="up" className="btn quiet small" disabled={i === 0}>Earlier</Submit><Submit name="dir" value="down" className="btn quiet small" disabled={i === queue.length - 1}>Later</Submit></ActionForm>
              <When p={p} label="Change time" /><Cancel p={p} /></div></>}
        </div></li>)}</ol>
        : !stuck.length && <p>Nothing is waiting. <Link href="/today">Approve a draft</Link> and it will show up here.</p>}
    </>
  );
}
