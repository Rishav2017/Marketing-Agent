// What other programs may do, shared by the REST API and the MCP server.
// There is deliberately no tool to approve, schedule or post: only a signed-in person can.
import { z } from 'zod';
import { Friendly } from './ai';
import { sha256, token } from './crypto';
import { q, tx } from './db';
import { env } from './env';
import { context, enqueue, replyIdeas, rewrite, sift } from './jobs';
import { recentTexts } from './posts';
import { results } from './stats';
import { local } from './time';
import type { SessionUser } from './auth';

export async function userFromKey(req: Request): Promise<SessionUser | null> {
  const key = req.headers.get('authorization')?.match(/^Bearer (xa_[\w-]{20,})$/)?.[1];
  if (!key) return null;
  const [k] = await q('update api_keys set last_used_at=now() where key_hash=$1 returning user_id', [sha256(key)]);
  return k ? (await q<SessionUser>('select id, email, tz, posts_per_day, product_url, user_notes, verified from users where id=$1', [k.user_id]))[0] : null;
}

type Tool = { description: string; readOnly: boolean; input: z.ZodType; run: (u: SessionUser, input: any) => Promise<object> };
const tool = <S extends z.ZodType>(description: string, readOnly: boolean, input: S, run: (u: SessionUser, i: z.infer<S>) => Promise<object>): Tool => ({ description, readOnly, input, run });
const none = z.object({}), MAX_OPEN = 20;
const approveAt = () => env.appUrl + '/today';
const DRAFT = 'id, text, type, media_idea, why, suggested_time, needs_review, draft_date';

export const TOOLS: Record<string, Tool> = {
  get_profile: tool('What is known about the product: summary, audience, features, pricing, proof, voice, claims to avoid. Facts with needs_review are not confirmed by the user yet.', true, none,
    async u => { const c = await context(u); return { product_url: u.product_url, user_notes: c.USER_NOTES, profile: c.PROFILE }; }),
  list_drafts: tool('Drafts that wait for the user to approve them.', true, none,
    async u => ({ approve_at: approveAt(), drafts: await q(`select ${DRAFT} from posts where user_id=$1 and status='draft' order by created_at`, [u.id]) })),
  create_draft: tool('Add a draft X post for the user to review. It is not posted: the user must approve it in the app. Under 280 characters, at most one link, no hashtags.', false,
    z.object({ text: z.string().min(1).max(2000), type: z.enum(['insight', 'data', 'demo', 'update', 'story', 'opinion', 'question']).optional(), media_idea: z.string().max(400).optional(), why: z.string().max(400).optional().describe('Why this post is worth sending'), suggested_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe('HH:MM, 24-hour, in the user\'s time zone') }),
    async (u, i) => tx(async q => {
      await q('select 1 from users where id=$1 for update', [u.id]);
      const open = (await q(`select text from posts where user_id=$1 and status='draft'`, [u.id])).map(r => r.text);
      if (open.length >= MAX_OPEN) throw new Friendly('There are already 20 drafts waiting. The user should review those first.');
      const { good, bad } = sift([{ text: i.text, type: i.type ?? '', media_idea: i.media_idea ?? '', why: i.why ?? '', suggested_time: i.suggested_time ?? '', needs_review: true }], [...open, ...await recentTexts(q, u.id)]);
      if (!good.length) throw new Friendly(bad[0].replace(/^posts\.0: /, ''));
      const d = good[0];
      // Text from another program is always marked for a fact check.
      const [row] = await q(`insert into posts (user_id, source, status, text, type, media_idea, why, suggested_time, needs_review, has_link, draft_date) values ($1,'ai','draft',$2,$3,$4,$5,$6,true,$7,$8) returning ${DRAFT}`,
        [u.id, d.text, d.type, d.media_idea, d.why, d.suggested_time, d.has_link, local(new Date(), u.tz).date]);
      return { draft: row, next: `The user approves it at ${approveAt()}` };
    })),
  rewrite_draft: tool('Replace one draft with a new version written by the app\'s AI.', false, z.object({ id: z.uuid(), instruction: z.string().max(500).optional() }),
    async (u, i) => { await rewrite(u, i.id, i.instruction ?? ''); return { draft: (await q(`select ${DRAFT} from posts where id=$1 and user_id=$2`, [i.id, u.id]))[0] }; }),
  write_drafts: tool('Ask the app to write 4 new drafts in the background. Takes a minute or two. Then call list_drafts.', false, none,
    async u => {
      await context(u);
      const [busy] = await q(`select 1 from jobs where user_id=$1 and kind='drafts' and status in ('queued','running')`, [u.id]);
      if (!busy) await enqueue(u.id, 'drafts', 'now:' + token(9));
      return { started: true };
    }),
  get_queue: tool('Approved posts and when they go out.', true, none,
    async u => ({ time_zone: u.tz, posts: await q(`select id, text, status, publish_at, error from posts where user_id=$1 and status in ('approved','publishing','failed','missed') order by publish_at`, [u.id]) })),
  get_results: tool('Posts from the last 90 days with their numbers. "ratio" is views compared with the user\'s own average. Also the weekly notes on what worked.', true, z.object({ limit: z.number().int().min(1).max(200).default(50) }),
    async (u, i) => ({ posts: (await results(u.id)).slice(0, i.limit), notes: await q('select week, text from notes where user_id=$1 order by week desc limit 12', [u.id]) })),
  reply_ideas: tool('Two angles for answering someone else\'s post. The user writes and sends the reply on X.', true, z.object({ post: z.string().min(5).max(4000) }),
    async (u, i) => ({ replies: await replyIdeas(u, i.post) })),
  add_note: tool('Add something the user wants the writer to know or change. Notes win over the website, so pass on only what the user said.', false, z.object({ note: z.string().min(1).max(1000) }),
    async (u, i) => {
      const r = await q(`update users set user_notes = trim(both E'\\n' from user_notes || E'\\n' || $2) where id=$1 and length(user_notes) + length($2) < 5000 returning user_notes`, [u.id, i.note.trim()]);
      if (!r.length) throw new Friendly('The notes are full. The user can shorten them on the Product page.');
      return { user_notes: r[0].user_notes };
    }),
};
export const describe = () => Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: z.toJSONSchema(t.input, { io: 'input' }), annotations: { readOnlyHint: t.readOnly, destructiveHint: false } }));

export type Outcome = { ok: true; data: object } | { ok: false; status: number; error: string };
export async function runTool(u: SessionUser, name: string, input: unknown): Promise<Outcome> {
  if (!Object.hasOwn(TOOLS, name)) return { ok: false, status: 404, error: `There is no tool called ${name}.` };
  const p = TOOLS[name].input.safeParse(input ?? {});
  if (!p.success) return { ok: false, status: 400, error: p.error.issues.map(x => `${x.path.join('.') || 'input'}: ${x.message}`).join('; ') };
  try { return { ok: true, data: await TOOLS[name].run(u, p.data) }; }
  catch (e) {
    if (e instanceof Friendly) return { ok: false, status: 422, error: e.message };
    console.error(`[tool ${name}]`, (e as Error).message);
    return { ok: false, status: 500, error: 'Something went wrong. Please try again.' };
  }
}
