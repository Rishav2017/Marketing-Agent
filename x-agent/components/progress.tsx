'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

const STEPS = { research: [['site', 'Reading your website'], ['posts', 'Reading your posts on X'], ['thinking', 'Working out what your product is about']], drafts: [['reading', 'Checking your news and results'], ['writing', 'Writing your posts']] } as const;
type Job = { status: string; step: string; attempts: number; error: string | null };
/** Watches a background job and moves on when it ends. */
export function Progress({ kind, next, skipX }: { kind: 'research' | 'drafts'; next?: string; skipX?: boolean }) {
  const router = useRouter();
  const [job, setJob] = useState<Job | null>(null);
  useEffect(() => {
    let on = true, t: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const j: Job | undefined = (await (await fetch('/api/job', { cache: 'no-store' })).json())[kind];
        if (!on) return;
        setJob(j ?? null);
        if (j && ['done', 'failed'].includes(j.status)) { if (j.status === 'done' && next) router.push(next); router.refresh(); return; }
      } catch { /* offline for a moment: keep looking */ }
      if (on) t = setTimeout(look, 2000);
    };
    look();
    return () => { on = false; clearTimeout(t); };
  }, [kind, next, router]);
  const steps = STEPS[kind].filter(([k]) => !(skipX && k === 'posts')), at = Math.max(0, steps.findIndex(([k]) => k === job?.step));
  return (
    <div className="progress" role="status">
      <ol>{steps.map(([k, label], i) => <li key={k} className={i < at ? 'past' : i === at ? 'now' : ''}>{label}</li>)}</ol>
      <p className="hint">{job?.status === 'queued' && job.attempts > 0 ? 'That did not work the first time. Trying again shortly.' : 'This usually takes a minute or two. You can close this page and come back.'}</p>
    </div>
  );
}
