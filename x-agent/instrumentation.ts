// On a normal server the app keeps its own clock. On Vercel, vercel.json calls /api/cron instead.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.VERCEL || process.env.RUN_JOBS_IN_PROCESS === 'false') return;
  const { tick, runJobs } = await import('./lib/jobs');
  const run = () => tick().then(() => { void runJobs().catch(e => console.error('[jobs]', e.message)); }).catch(e => console.error('[tick]', e.message));
  setTimeout(run, 3000);
  setInterval(run, 60_000);
}
