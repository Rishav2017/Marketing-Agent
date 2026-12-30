'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ActionForm, Submit } from './form';
import { createKey, getReplies, type State } from '@/lib/actions';

const NAV = [['/today', 'Today'], ['/queue', 'Queue'], ['/results', 'Results'], ['/replies', 'Replies'], ['/product', 'Product'], ['/settings', 'Settings']];
export function Nav() {
  const at = usePathname();
  return <nav aria-label="Main">{NAV.map(([h, l]) => <Link key={h} href={h} aria-current={at === h ? 'page' : undefined}>{l}</Link>)}</nav>;
}
export function TzField() {
  const [tz, set] = useState('');
  useEffect(() => set(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  return <input type="hidden" name="tz" value={tz} />;
}
export function Copy({ text }: { text: string }) {
  const [ok, set] = useState(false);
  return <button className="btn quiet small" onClick={() => navigator.clipboard.writeText(text).then(() => { set(true); setTimeout(() => set(false), 1500); })}>{ok ? 'Copied' : 'Copy'}</button>;
}
export function KeyMaker({ mcpUrl }: { mcpUrl: string }) {
  const [r, set] = useState<State>(null);
  const command = r?.key && `claude mcp add --transport http x-agent ${mcpUrl} --header "Authorization: Bearer ${r.key}"`;
  return (
    <>
      <ActionForm action={createKey} onDone={set}><label htmlFor="kname">Name of the tool that will use it</label><div className="join"><input id="kname" name="name" maxLength={60} required placeholder="Marketing agent" /><Submit busy="Creating" className="btn quiet">Create key</Submit></div></ActionForm>
      {r?.key && command && <div className="aside" role="status">
        <p><b>Copy this key now.</b> It is shown only once.</p><pre>{r.key}</pre><Copy text={r.key} />
        <p>To use it in Claude Code, run this:</p><pre>{command}</pre><Copy text={command} /></div>}
    </>
  );
}
export function ReplyTool() {
  const [r, set] = useState<State>(null);
  return (
    <>
      <ActionForm action={getReplies} onDone={set} className="stack">
        <label htmlFor="post">Their post</label>
        <textarea id="post" name="post" rows={5} maxLength={4000} required placeholder="Paste the text of the post here" />
        <label htmlFor="url">Link to the post <span className="hint">(optional, so you can open it from here)</span></label>
        <input id="url" name="url" type="url" placeholder="https://x.com/name/status/123" />
        <div><Submit busy="Thinking">Give me 2 angles</Submit></div>
      </ActionForm>
      {r?.replies && <section aria-live="polite">
        <h2>Two ways to answer</h2>
        <ul className="plain">{r.replies.map((t, i) => <li key={i} className="draft"><p className="post">{t}</p><div className="row"><Copy text={t} /></div></li>)}</ul>
        {r.postUrl ? <a className="btn" href={r.postUrl} target="_blank" rel="noopener noreferrer">Open their post on X</a> : <p className="hint">Add the link to their post next time to open it from here.</p>}
      </section>}
    </>
  );
}
