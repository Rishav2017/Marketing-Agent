import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionForm, Submit } from '@/components/form';
import { AddItem, ProfileItem } from '@/components/item';
import { Progress } from '@/components/progress';
import { researchAgain, saveNotes } from '@/lib/actions';
import { requireUser, xState } from '@/lib/auth';
import { q } from '@/lib/db';
import { LABEL, MANY, ONE, type Item, type Key, type Profile } from '@/lib/profile';
export const metadata = { title: 'Product' };
const ORDER: Key[] = ['one_line', 'audience', 'problem', 'result', 'features', 'pricing', 'proof', 'difference', 'recent_news', 'topics', 'avoid', 'voice', 'what_works'];
export default async function Product() {
  const u = await requireUser(), x = await xState(u.id);
  const [r] = await q<{ data: Profile }>('select data from profiles where user_id=$1', [u.id]);
  if (!r) redirect('/start');
  const [job] = await q(`select status, error from jobs where user_id=$1 and kind='research' order by created_at desc limit 1`, [u.id]);
  const p = r.data, items = (k: Key): Item[] => ((MANY as readonly string[]).includes(k) ? p[k] as Item[] : [p[k] as Item | null].filter(Boolean) as Item[]);
  const open = ORDER.flatMap(items).filter(i => i.needs_review).length;
  return (
    <>
      <h1>What we know about your product</h1>
      <p>{open ? `${open} ${open === 1 ? 'fact needs' : 'facts need'} a quick check from you. ` : 'Everything here is checked. '}Your drafts use only what is on this page. <Link href="/today">See today&apos;s drafts</Link></p>
      <section className="aside">
        <ActionForm action={saveNotes} className="stack">
          <label htmlFor="notes"><b>Anything to add or change?</b> Your notes always win over the website.</label>
          {p.optional_questions.length > 0 && <ul className="hint">{p.optional_questions.map(t => <li key={t}>{t}</li>)}</ul>}
          <textarea id="notes" name="notes" rows={4} maxLength={5000} defaultValue={u.user_notes} />
          <div><Submit busy="Saving" className="btn quiet">Save notes</Submit></div>
        </ActionForm>
      </section>
      <dl className="profile">{ORDER.map(k => { const list = items(k); return (
        <div key={k}><dt>{LABEL[k]}</dt><dd><ul className="plain">{list.map(i => <ProfileItem key={i.value} k={k} item={i} />)}</ul>
          {(!list.length || (MANY as readonly string[]).includes(k)) && <AddItem k={k} first={!list.length} />}</dd></div>); })}</dl>
      {p.missing.length > 0 && <p className="hint">We could not find: {p.missing.join(', ')}.</p>}
      <section className="aside">
        <h2>Sources</h2>
        <p>We read {u.product_url}{x ? ` and @${x.username}` : ''} again every week. Your edits stay. <Link href="/start">Change the link</Link></p>
        {job && ['queued', 'running'].includes(job.status) ? <Progress kind="research" skipX={!x} /> : <>
          {job?.status === 'failed' && <p className="msg bad">{job.error}</p>}
          <ActionForm action={researchAgain} quiet><Submit className="btn quiet" busy="Starting">Read my sources again</Submit></ActionForm></>}
      </section>
    </>
  );
}
