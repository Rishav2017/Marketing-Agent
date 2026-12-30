import { currentUser } from '@/lib/auth';
import { q } from '@/lib/db';
export async function GET() {
  const u = await currentUser();
  if (!u) return Response.json({}, { status: 401 });
  const rows = await q(`select distinct on (kind) kind, status, step, attempts, error from jobs where user_id=$1 and (status<>'done' or attempts>0) order by kind, created_at desc`, [u.id]);
  return Response.json(Object.fromEntries(rows.map(r => [r.kind, r])), { headers: { 'cache-control': 'no-store' } });
}
