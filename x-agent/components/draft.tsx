'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionForm, Submit } from './form';
import { addImage, approveDraft, dropImage, editDraft, iPostedIt, rewriteDraft, skipDraft } from '@/lib/actions';
import { countChars } from '@/lib/rules';

export type DraftView = { id: string; text: string; type: string; status: string; suggested: string; when: string | null; media: string; why: string; review: boolean; image: string | null; alt: string };
export function Count({ text }: { text: string }) {
  const n = countChars(text);
  return <span className={'count' + (n > 280 ? ' over' : n > 260 ? ' near' : '')} aria-label={`${n} of 280 characters`}>{n} / 280</span>;
}
export function Picture({ id, src, alt, removable }: { id: string; src: string; alt: string; removable?: boolean }) {
  return (
    <figure className="picture"><img src={src} alt={alt || 'Picture for this post'} />
      {removable && <ActionForm action={dropImage}><input type="hidden" name="id" value={id} /><Submit className="btn quiet small">Remove picture</Submit></ActionForm>}</figure>
  );
}
const MAX_MB = 4;
function AddPicture({ id, onDone }: { id: string; onDone: () => void }) {
  const [big, setBig] = useState(false);
  return (
    <ActionForm action={addImage} className="sub stack" onDone={onDone}>
      <input type="hidden" name="id" value={id} />
      <label htmlFor={'i' + id}>Picture (JPG, PNG or WebP, up to {MAX_MB} MB)</label>
      <input id={'i' + id} type="file" name="image" accept="image/jpeg,image/png,image/webp" required onChange={e => setBig((e.target.files?.[0]?.size ?? 0) > MAX_MB * 1e6)} />
      {big && <p className="msg bad" role="alert">That picture is too big. The limit is {MAX_MB} MB.</p>}
      <label htmlFor={'a' + id}>What it shows, for people who cannot see it</label>
      <input id={'a' + id} name="alt" maxLength={1000} />
      <div><Submit busy="Adding" disabled={big}>Add picture</Submit></div>
    </ActionForm>
  );
}
export function PostByHand({ id, text, blocked, image }: { id: string; text: string; blocked: string | null; image?: string | null }) {
  const [opened, setOpened] = useState(false);
  if (blocked) return <p className="hint">Wait before posting this one. {blocked}</p>;
  return (
    <div className="row">
      {image && <a className="btn quiet" href={image} download>1. Save the picture</a>}
      <a className={opened ? 'btn quiet' : 'btn'} href={`https://x.com/intent/post?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(true)}>{image ? '2. Post on X and add it' : 'Post on X'}</a>
      {opened && <ActionForm action={iPostedIt}><input type="hidden" name="id" value={id} /><Submit busy="Saving">Yes, I posted it</Submit></ActionForm>}
    </div>
  );
}
export function DraftCard({ d, byHand }: { d: DraftView; byHand?: ReactNode }) {
  const [mode, setMode] = useState<'view' | 'edit' | 'rewrite' | 'picture'>('view');
  const [text, setText] = useState(d.text);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(d.text), [d.text]);
  useEffect(() => { if (mode === 'edit') area.current?.focus(); }, [mode]);
  const hidden = <input type="hidden" name="id" value={d.id} />;

  if (d.status !== 'draft') return (
    <li className="draft done">
      <p className="post">{d.text}</p>
      {d.image && <Picture id={d.id} src={d.image} alt={d.alt} />}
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
          {d.image && <Picture id={d.id} src={d.image} alt={d.alt} removable />}
          <div className="notes">
            {d.media && <p><b>Picture or video:</b> {d.media}</p>}
            {d.why && <p><b>Why this one:</b> {d.why}</p>}
          </div>
          <div className="row">
            <ActionForm action={approveDraft}>{hidden}<Submit busy="Approving">Approve</Submit></ActionForm>
            <button className="btn quiet" onClick={() => setMode('edit')}>Edit</button>
            <button className="btn quiet" aria-expanded={mode === 'rewrite'} onClick={() => setMode(mode === 'rewrite' ? 'view' : 'rewrite')}>Rewrite</button>
            <button className="btn quiet" aria-expanded={mode === 'picture'} onClick={() => setMode(mode === 'picture' ? 'view' : 'picture')}>{d.image ? 'Change picture' : 'Add picture'}</button>
            <ActionForm action={skipDraft}>{hidden}<Submit className="btn quiet">Skip</Submit></ActionForm>
            <Count text={d.text} />
          </div>
          {mode === 'picture' && <AddPicture id={d.id} onDone={() => setMode('view')} />}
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
