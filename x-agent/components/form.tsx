'use client';
import { createContext, startTransition, useActionState, useContext, useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { State } from '@/lib/actions';

const Pending = createContext(false);
type Action = (s: State, f: FormData) => Promise<State>;

/** A form that keeps what you typed if something goes wrong, and says what happened. */
export function ActionForm({ action, children, className, onDone, quiet }: { action: Action; children: ReactNode; className?: string; onDone?: (s: State) => void; quiet?: boolean }) {
  const [state, dispatch, pending] = useActionState(action, null);
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => { if (state && !state.error) done.current?.(state); }, [state]);
  return (
    <form className={className} onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter); if (!pending) startTransition(() => dispatch(f)); }}>
      <Pending.Provider value={pending}>{children}</Pending.Provider>
      {state?.error && <p className="msg bad" role="alert">{state.error}</p>}
      {!quiet && state?.ok && <p className="msg good" role="status">{state.ok}</p>}
    </form>
  );
}
export function Submit({ children, busy, className = 'btn', ...rest }: { busy?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const pending = useContext(Pending);
  return <button {...rest} type="submit" className={className} disabled={pending || rest.disabled}>{pending && busy ? busy : children}</button>;
}
