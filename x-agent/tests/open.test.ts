import { afterEach, beforeAll, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { q } from '@/lib/db';
import { sha256 } from '@/lib/crypto';
import { handleMcp } from '@/lib/mcp';
import { chat, missingSettings } from '@/lib/model';
import { runTool, TOOLS, userFromKey } from '@/lib/tools';
let u: any;
beforeAll(async () => { process.env.PGLITE_DIR = 'memory://'; [u] = await q(`insert into users (email,password_hash) values ('a@a.com','x') returning *`); await q('insert into api_keys (user_id,name,key_hash) values ($1,$2,$3)', [u.id, 'n', sha256('xa_' + 'k'.repeat(30))]); });
const before = { ...process.env }; afterEach(() => { for (const k of ['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'CLAUDE_BIN', 'X_CLIENT_SECRET']) before[k] === undefined ? delete process.env[k] : process.env[k] = before[k]; });
const ask = (key?: string) => new Request('http://a/', { headers: key ? { authorization: 'Bearer ' + key } : {} });

it('needs a real key', async () => { expect(await userFromKey(ask())).toBeNull(); expect(await userFromKey(ask('xa_' + 'z'.repeat(30)))).toBeNull(); expect((await userFromKey(ask('xa_' + 'k'.repeat(30))))!.id).toBe(u.id); });
it('other programs can add drafts but nothing can approve or post', async () => {
  expect(Object.keys(TOOLS).filter(k => /approve|publish|post$|schedule/.test(k))).toEqual([]);
  const r: any = await runTool(u, 'create_draft', { text: 'A calm sentence from another agent #growth' }); expect(r.data.draft).toMatchObject({ text: 'A calm sentence from another agent', needs_review: true });
  expect((await q('select status from posts'))).toEqual([{ status: 'draft' }]);
  expect(await runTool(u, 'create_draft', { text: 'A calm sentence from another agent!' })).toMatchObject({ ok: false, status: 422 });
  expect(await runTool(u, 'create_draft', { text: 'x'.repeat(300) })).toMatchObject({ ok: false, error: expect.stringContaining('280') });
  expect(await runTool(u, 'create_draft', {})).toMatchObject({ status: 400 }); expect(await runTool(u, 'constructor', {})).toMatchObject({ status: 404 });
});
it('speaks MCP', async () => {
  const say = (method: string, params?: object, id: any = 1) => handleMcp(u, { jsonrpc: '2.0', id, method, params }) as any;
  expect((await say('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion).toBe('2025-06-18'); expect((await say('initialize', { protocolVersion: 'old' })).result.protocolVersion).toBe('2025-11-25');
  const { tools } = (await say('tools/list')).result; expect(tools).toHaveLength(9); expect(tools.every((t: any) => t.inputSchema.type === 'object')).toBe(true);
  expect(JSON.parse((await say('tools/call', { name: 'list_drafts' })).result.content[0].text).drafts).toHaveLength(1);
  expect((await say('tools/call', { name: 'get_profile' })).result.isError).toBe(true); expect((await say('nope')).error.code).toBe(-32601);
  expect(await handleMcp(u, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull(); expect(await handleMcp(u, [])).toHaveProperty('error');
  await runTool(u, 'add_note', { note: 'Say "board"' }); await runTool(u, 'add_note', { note: 'Never say "synergy"' }); expect((await q('select user_notes n from users'))[0].n).toBe('Say "board"\nNever say "synergy"');
});
it('says which AI settings are missing, and refuses unknown providers', () => { Object.assign(process.env, { AI_PROVIDER: 'openai', AI_BASE_URL: '', AI_MODEL: 'm' }); expect(missingSettings()).toEqual(['AI_BASE_URL']); process.env.AI_PROVIDER = 'claude'; expect(missingSettings()).toEqual([]); process.env.AI_PROVIDER = 'x'; expect(missingSettings()[0]).toMatch(/openai, claude/); });
it('runs the local claude command without app secrets', async () => {
  const bin = path.join(mkdtempSync(path.join(os.tmpdir(), 'c-')), 'claude');
  writeFileSync(bin, `#!${process.execPath}\nlet s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({is_error:false,result:JSON.stringify({s,secret:process.env.X_CLIENT_SECRET??null,args:process.argv.slice(2)})})))`); chmodSync(bin, 0o755);
  Object.assign(process.env, { AI_PROVIDER: 'claude', CLAUDE_BIN: bin, X_CLIENT_SECRET: 'hush', AI_MODEL: 'sonnet' });
  const r = JSON.parse(await chat([{ role: 'system', content: 'S' }, { role: 'user', content: 'hello' }])); expect(r).toMatchObject({ s: 'hello', secret: null }); expect(r.args[r.args.indexOf('--tools') + 1]).toBe(''); expect(r.args).toContain('sonnet');
  process.env.CLAUDE_BIN = '/nope/claude'; await expect(chat([{ role: 'user', content: 'x' }])).rejects.toThrow(/not found/);
});
