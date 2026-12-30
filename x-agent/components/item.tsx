'use client';
import { useState } from 'react';
import { ActionForm, Submit } from './form';
import { changeItem } from '@/lib/actions';
import type { Item, Key } from '@/lib/profile';

const from = (s: string) => ({ PAST_POSTS: 'your past posts', X_PROFILE: 'your X profile', USER_NOTES: 'your notes', You: 'you' }[s] ?? s.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''));
export function ProfileItem({ k, item }: { k: Key; item: Item }) {
  const [edit, setEdit] = useState(false);
  const hidden = <><input type="hidden" name="key" value={k} /><input type="hidden" name="was" value={item.value} /></>;
  if (edit) return (
    <li><ActionForm action={changeItem} onDone={() => setEdit(false)}>
      {hidden}
      <textarea aria-label="Edit this item" name="value" rows={3} defaultValue={item.value} autoFocus />
      <div className="row"><Submit name="op" value="save" busy="Saving">Save</Submit><button type="button" className="btn quiet" onClick={() => setEdit(false)}>Cancel</button><Submit name="op" value="remove" className="btn quiet danger">Remove</Submit></div>
    </ActionForm></li>
  );
  return (
    <li className={item.needs_review ? 'review' : ''}>
      <div className="fact"><p>{item.value}</p><small>{item.source ? `From ${from(item.source)}` : 'Source unknown'}{item.by === 'confirmed' && ', confirmed by you'}</small></div>
      <div className="row tight">
        {item.needs_review && <ActionForm action={changeItem}>{hidden}<Submit name="op" value="confirm" className="btn small">Confirm</Submit></ActionForm>}
        <button className="btn quiet small" onClick={() => setEdit(true)}>Edit</button>
      </div>
    </li>
  );
}
export function AddItem({ k, first }: { k: Key; first?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button className="link" onClick={() => setOpen(true)}>{first ? 'Not found. Add it yourself' : 'Add another'}</button>;
  return (
    <ActionForm action={changeItem} onDone={() => setOpen(false)}>
      <input type="hidden" name="key" value={k} />
      <textarea aria-label="New item" name="value" rows={2} autoFocus />
      <div className="row"><Submit name="op" value="save" busy="Saving">Add</Submit><button type="button" className="btn quiet" onClick={() => setOpen(false)}>Cancel</button></div>
    </ActionForm>
  );
}
