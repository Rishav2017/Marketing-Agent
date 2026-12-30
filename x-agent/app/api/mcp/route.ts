import { after } from 'next/server';
import { runJobs } from '@/lib/jobs';
import { handleMcp } from '@/lib/mcp';
import { userFromKey } from '@/lib/tools';
export const maxDuration = 300;
export async function POST(req: Request) {
  const u = await userFromKey(req);
  if (!u) return Response.json({ error: 'Send an API key from Settings as "Authorization: Bearer <key>".' }, { status: 401 });
  const m = await req.json().catch(() => null), answer = await handleMcp(u, m);
  if (m?.params?.name === 'write_drafts') after(() => runJobs());
  return answer ? Response.json(answer) : new Response(null, { status: 202 });
}
export const GET = () => new Response(null, { status: 405, headers: { allow: 'POST' } });
