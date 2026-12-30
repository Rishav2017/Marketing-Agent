import { KeyMaker } from '@/components/misc';
import { ActionForm, Submit } from '@/components/form';
import { XNotice } from '@/components/xnotice';
import { deleteEverything, disconnectX, logOut, removeKey, resendVerify, saveSettings } from '@/lib/actions';
import { requireUser, xState } from '@/lib/auth';
import { q } from '@/lib/db';
import { env } from '@/lib/env';
export const metadata = { title: 'Settings' };
export default async function Settings({ searchParams }: { searchParams: Promise<{ x?: string }> }) {
  const u = await requireUser(), x = await xState(u.id), { x: notice } = await searchParams;
  const zones = [...new Set([u.tz, 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort();
  const keys = await q('select id, name, last_used_at from api_keys where user_id=$1 order by created_at', [u.id]);
  const day = (d: Date) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: u.tz }).format(d);
  return (
    <div className="narrow">
      <h1>Settings</h1>
      <section><ActionForm action={saveSettings} className="stack">
        <label htmlFor="tz">Time zone</label><select id="tz" name="tz" defaultValue={u.tz}>{zones.map(z => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</select>
        <label htmlFor="n">Most posts in one day</label><select id="n" name="posts_per_day" defaultValue={u.posts_per_day}>{[1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}</select>
        <small className="hint">Posts are always at least 2 hours apart, with at most one link post a day.</small>
        <div><Submit busy="Saving">Save</Submit></div></ActionForm></section>
      <section><h2>X account</h2><XNotice code={notice} />
        {x ? <><p>{x.status === 'connected' ? `Connected as @${x.username}.` : `@${x.username} needs to be connected again.`}</p><div className="row">{x.status !== 'connected' && <a className="btn" href="/api/x/connect">Connect again</a>}<ActionForm action={disconnectX}><Submit className="btn quiet" busy="Disconnecting">Disconnect X</Submit></ActionForm></div></>
          : env.xReady ? <><p>Connect once. Approved posts then go out on time, and the numbers come in on their own. X will ask you to allow reading, posting and adding pictures.</p><a className="btn" href="/api/x/connect">Connect X</a></>
          : <p>Connecting X is not available here yet. You post with one click on X instead.</p>}</section>
      <section><h2>Connect other tools</h2><p>Let Claude or your marketing agent read your profile and results, and add drafts. They can never approve or post. That stays with you.</p>
        <ul className="plain keys">{keys.map(k => <li key={k.id}><span><b>{k.name}</b> <small>{k.last_used_at ? `last used ${day(k.last_used_at)}` : 'not used yet'}</small></span><ActionForm action={removeKey}><input type="hidden" name="id" value={k.id} /><Submit className="btn quiet small danger">Remove</Submit></ActionForm></li>)}</ul>
        <KeyMaker mcpUrl={env.appUrl + '/api/mcp'} /></section>
      <section><h2>Account</h2><p>You are logged in as {u.email}.</p>{!u.verified && <><p>Confirm this address to get an email when your drafts are ready.</p><ActionForm action={resendVerify}><Submit className="btn quiet" busy="Sending">Send the confirmation email</Submit></ActionForm><br /></>}<form action={logOut}><button className="btn quiet">Log out</button></form></section>
      <section><h2>Delete my data</h2><p>This deletes your account, profile, drafts, queue and results for good. Posts already on X stay there.</p>
        <ActionForm action={deleteEverything} className="stack"><label htmlFor="sure">Type <b>delete</b> to confirm</label><input id="sure" name="sure" autoComplete="off" autoCapitalize="none" /><div><Submit className="btn quiet danger" busy="Deleting">Delete everything</Submit></div></ActionForm></section>
    </div>
  );
}
