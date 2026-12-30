import { ActionForm, Submit } from '@/components/form';
import { Progress } from '@/components/progress';
import { XNotice } from '@/components/xnotice';
import { startResearch } from '@/lib/actions';
import { requireUser, xState } from '@/lib/auth';
import { q } from '@/lib/db';
import { env } from '@/lib/env';
export const metadata = { title: 'Start' };
export default async function Start({ searchParams }: { searchParams: Promise<{ x?: string }> }) {
  const u = await requireUser(), x = await xState(u.id), { x: notice } = await searchParams;
  const [job] = await q(`select status, error from jobs where user_id=$1 and kind='research' order by created_at desc limit 1`, [u.id]);
  if (job && ['queued', 'running'].includes(job.status)) return <><h1>Getting to know your product</h1><p>{u.product_url}</p><Progress kind="research" next="/product" skipX={!x} /></>;
  return (
    <div className="narrow">
      <h1>What are you building?</h1>
      <p>Give us the link and we will read the site for you.</p>
      <XNotice code={notice} />
      {job?.status === 'failed' && <p className="msg bad" role="alert">{job.error}</p>}
      <ActionForm action={startResearch} className="stack">
        <label htmlFor="url">Your product link</label>
        <input id="url" name="url" inputMode="url" autoCapitalize="none" autoComplete="url" required placeholder="yourproduct.com" defaultValue={u.product_url ?? ''} />
        <div><Submit busy="Starting" className="btn big">Research my product</Submit></div>
      </ActionForm>
      <section className="aside">
        <h2>Connect X</h2>
        {x ? <p>Connected as @{x.username}.</p> : env.xReady ? <>
          <p>We can then learn from your past posts, post what you approve on time, and read the numbers. You can skip this and connect later in Settings.</p>
          <a className="btn quiet" href="/api/x/connect?from=start">Connect X</a></>
          : <p>Connecting X is not available here yet. You will post with one click on X instead, and nothing else changes.</p>}
      </section>
    </div>
  );
}
