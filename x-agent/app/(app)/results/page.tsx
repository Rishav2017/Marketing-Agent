import { ActionForm, Submit } from '@/components/form';
import { pastePosts, saveStats } from '@/lib/actions';
import { requireUser, xState } from '@/lib/auth';
import { q } from '@/lib/db';
import { results, type Result } from '@/lib/stats';
export const metadata = { title: 'Results' };
const F = [['impressions', 'Views'], ['likes', 'Likes'], ['replies', 'Replies'], ['reposts', 'Reposts'], ['bookmarks', 'Bookmarks']] as const;
const KIND: Record<string, string> = { '24h': 'after 24 hours', '7d': 'after 7 days', import: 'when we read your posts', manual: 'typed by you' };
const versus = (r: number) => r >= 1.15 ? `${r.toFixed(1)} times your average` : r <= 0.85 ? `${Math.round((1 - r) * 100)}% below your average` : 'About your average';
export default async function Results() {
  const u = await requireUser(), x = await xState(u.id), list = await results(u.id);
  const notes = await q('select week, text from notes where user_id=$1 order by week desc limit 12', [u.id]);
  const week = (w: string) => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(w + 'T00:00:00Z'));
  const Stats = ({ r }: { r: Result }) => <details><summary className="btn quiet small">{r.kind ? 'Change numbers' : 'Add numbers'}</summary><ActionForm action={saveStats} className="numbers"><input type="hidden" name="id" value={r.id} />
    {F.map(([k, l]) => <label key={k}>{l}<input name={k} inputMode="numeric" defaultValue={r[k] ?? ''} /></label>)}<Submit busy="Saving">Save</Submit></ActionForm></details>;
  return (
    <>
      <h1>Results</h1>
      <section><h2>What I learned</h2>
        {notes.length ? notes.map(n => <article key={n.week} className="lesson"><h3>Week of {week(n.week)}</h3><p>{n.text}</p></article>) : <p>Notes appear here once a few posts have numbers.</p>}</section>
      <section><h2>Your posts, last 90 days</h2>
        {list.length ? <ul className="plain results">{list.map(r => <li key={r.id}>
          <p className="post">{r.text}</p>
          <p className="hint">{r.posted_at ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: u.tz }).format(r.posted_at) : 'Pasted by you'}{r.kind && `, numbers ${KIND[r.kind]}`}{r.x_post_id && <>, <a href={`https://x.com/i/status/${r.x_post_id}`} target="_blank" rel="noopener noreferrer">open on X</a></>}</p>
          {r.kind ? <dl className="nums">{F.map(([k, l]) => r[k] != null && <div key={k}><dt>{l}</dt><dd>{r[k]!.toLocaleString('en-US')}</dd></div>)}{r.link_clicks != null && <div><dt>Link clicks</dt><dd>{r.link_clicks}</dd></div>}</dl> : <p className="hint">{x && r.x_post_id ? 'Numbers arrive 24 hours after posting.' : 'No numbers yet.'}</p>}
          {r.ratio != null && <p className={r.ratio >= 1.15 ? 'up' : 'hint'}>{versus(r.ratio)}</p>}
          {!r.x_post_id && <Stats r={r} />}
        </li>)}</ul> : <p>Nothing posted yet.</p>}</section>
      {!x && <section className="aside"><h2>Add your old posts</h2>
        <ActionForm action={pastePosts} className="stack"><label htmlFor="posts">Paste posts you wrote before. Put a line with --- between them. We use them to learn your voice and to avoid repeats.</label>
          <textarea id="posts" name="posts" rows={6} required /><div><Submit busy="Adding" className="btn quiet">Add posts</Submit></div></ActionForm></section>}
    </>
  );
}
