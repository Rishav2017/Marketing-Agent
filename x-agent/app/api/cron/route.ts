import { after } from 'next/server';
import { safeEqual } from '@/lib/crypto';
import { runJobs, tick } from '@/lib/jobs';
export const maxDuration = 300;
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return new Response('Not allowed', { status: 401 });
  const done = await tick();
  after(() => runJobs());
  return Response.json(done);
}
