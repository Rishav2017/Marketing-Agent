import { after } from 'next/server';
import { runJobs } from '@/lib/jobs';
import { describe, runTool, userFromKey } from '@/lib/tools';
export const maxDuration = 300;
type Ctx = { params: Promise<{ tool?: string[] }> };
const no = () => Response.json({ error: 'Send an API key from Settings as "Authorization: Bearer <key>".' }, { status: 401 });
/** GET /api/v1 lists the tools and their inputs. */
export async function GET(req: Request, { params }: Ctx) {
  if (!await userFromKey(req)) return no();
  if ((await params).tool) return Response.json({ error: 'Use POST to run a tool.' }, { status: 405 });
  return Response.json({ tools: describe() });
}
/** POST /api/v1/<tool> with a JSON body runs one. */
export async function POST(req: Request, { params }: Ctx) {
  const u = await userFromKey(req);
  if (!u) return no();
  const raw = await req.text(), name = (await params).tool?.join('/') ?? '';
  let input: unknown = {};
  try { if (raw.trim()) input = JSON.parse(raw); } catch { return Response.json({ error: 'The body is not valid JSON.' }, { status: 400 }); }
  const r = await runTool(u, name, input);
  if (name === 'write_drafts') after(() => runJobs());
  return r.ok ? Response.json(r.data) : Response.json({ error: r.error }, { status: r.status });
}
