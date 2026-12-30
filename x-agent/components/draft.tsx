'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionForm, Submit } from './form';
import { approveDraft, editDraft, iPostedIt, rewriteDraft, skipDraft } from '@/lib/actions';
import { countChars } from '@/lib/rules';

export type DraftView = { id: string; text: string; type: string; status: string; suggested: string; when: string | null; media: string; why: string; review: boolean };
export function Count({ text }: { text: string }) {
  const n = countChars(text);
  return <span className={'count' + (n > 280 ? ' over' : n > 260 ? ' near' : '')} aria-label={`${n} of 280 characters`}>{n} / 280</span>;
}
export function PostByHand({ id, text, blocked }: { id: string; text: string; blocked: string | null }) {
  const [opened, setOpened] = useState(false);
  if (blocked) return <p className="hint">Wait before posting this one. {blocked}</p>;
  return (
    <div className="row">
      <a className={opened ? 'btn quiet' : 'btn'} href={`https://x.com/intent/post?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(true)}>Post on X</a>
      {opened && <ActionForm action={iPostedIt}><input type="hidden" name="id" value={id} /><Submit busy="Saving">Yes, I posted it</Submit></ActionForm>}
    </div>
  );
}
export function DraftCard({ d, byHand }: { d: DraftView; byHand?: ReactNode }) {
  const [mode, setMode] = useState<'view' | 'edit' | 'rewrite'>('view');
  const [text, setText] = useState(d.text);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(d.text), [d.text]);
  useEffect(() => { if (mode === 'edit') area.current?.focus(); }, [mode]);
  const hidden = <input type="hidden" name="id" value={d.id} />;

  if (d.status !== 'draft') return (
    <li className="draft done">
      <p className="post">{d.text}</p>
      <p className="hint">{d.status === 'posted' ? 'Posted' : d.status === 'approved' ? <>Approved for <b>{d.when}</b></> : 'Needs your attention in the Queue'}</p>
      {byHand}
    </li>
  );
  return (
    <li className="draft">
      <div className="meta">
        <span className="kind">{d.type || 'post'}</span>
        <span>Suggested for {d.suggested}</span>
        {d.review && <span className="badge" title="This post has a number, price, name or claim. Make sure it is right.">Check the facts</span>}
      </div>
      {mode === 'edit' ? (
        <ActionForm action={editDraft} onDone={() => setMode('view')} quiet>
          {hidden}
          <label className="sr" htmlFor={'t' + d.id}>Post text</label>
          <textarea ref={area} id={'t' + d.id} className="post" name="text" rows={6} value={text} onChange={e => setText(e.target.value)} />
          <div className="row"><Submit busy="Saving">Save</Submit><button type="button" className="btn quiet" onClick={() => { setText(d.text); setMode('view'); }}>Cancel</button><Count text={text} /></div>
        </ActionForm>
      ) : (
        <>
          <p className="post">{d.text}</p>
          <div className="notes">
            {d.media && <p><b>Picture or video:</b> {d.media}</p>}
            {d.why && <p><b>Why this one:</b> {d.why}</p>}
          </div>
          <div className="row">
            <ActionForm action={approveDraft}>{hidden}<Submit busy="Approving">Approve</Submit></ActionForm>
            <button className="btn quiet" onClick={() => setMode('edit')}>Edit</button>
            <button className="btn quiet" aria-expanded={mode === 'rewrite'} onClick={() => setMode(mode === 'rewrite' ? 'view' : 'rewrite')}>Rewrite</button>
            <ActionForm action={skipDraft}>{hidden}<Submit className="btn quiet">Skip</Submit></ActionForm>
            <Count text={d.text} />
          </div>
          {mode === 'rewrite' && (
            <ActionForm action={rewriteDraft} className="sub" onDone={() => setMode('view')}>
              {hidden}
              <label htmlFor={'r' + d.id}>What should change? You can leave this empty.</label>
              <div className="join"><input id={'r' + d.id} name="instruction" maxLength={500} placeholder="Shorter, and start with the result" /><Submit busy="Rewriting">Rewrite it</Submit></div>
            </ActionForm>
          )}
        </>
      )}
    </li>
  );
}
