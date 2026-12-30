// The one place that talks to an AI model. To add another provider, add a function to PROVIDERS.
// Uses Node only (no app imports), so scripts/check-ai.ts can run it on its own.
import { spawn } from 'node:child_process';
import os from 'node:os';

export type Msg = { role: 'system' | 'user' | 'assistant'; content: string };
type Provider = { missing: () => string[]; chat: (messages: Msg[]) => Promise<string> };
const LIMIT_MS = 280_000;

/** Any service with an OpenAI-compatible chat API, hosted or on this computer. */
const openai: Provider = {
  missing: () => ['AI_BASE_URL', 'AI_MODEL'].filter(k => !process.env[k]),
  async chat(messages) {
    const key = process.env.AI_API_KEY; // a model on your own computer often needs none
    const res = await fetch(process.env.AI_BASE_URL!.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: process.env.AI_MODEL, messages }),
      signal: AbortSignal.timeout(LIMIT_MS),
    });
    if (!res.ok) throw new Error(`AI service answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const text = ((await res.json()) as any)?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('AI service sent no text');
    return text;
  },
};

// The claude process gets these and nothing else, so it never sees this app's secrets.
const PASS = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TMPDIR|TEMP|TMP|SystemRoot|APPDATA|LOCALAPPDATA|USERPROFILE|XDG_\w+|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_\w+|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS)$/i;
/** The Claude Code login on this computer, used as a plain text model: no tools, no files, no settings. */
const claude: Provider = {
  missing: () => [],
  chat: messages => new Promise((resolve, reject) => {
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const rest = messages.filter(m => m.role !== 'system');
    const input = rest.length === 1 ? rest[0].content : rest.map(m => `${m.role === 'user' ? 'USER' : 'YOUR EARLIER ANSWER'}:\n${m.content}`).join('\n\n');
    const args = ['-p', '--output-format', 'json', '--system-prompt', system, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
      ...(process.env.AI_MODEL ? ['--model', process.env.AI_MODEL] : [])];
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd: os.tmpdir(), timeout: LIMIT_MS, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => PASS.test(k))) as NodeJS.ProcessEnv });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', d => { out += d; });
    child.stderr.setEncoding('utf8').on('data', d => { err += d; });
    child.on('error', e => reject(new Error((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'The claude command was not found. Install Claude Code, or set CLAUDE_BIN to its full path.' : e.message)));
    child.on('close', code => {
      try {
        const r = JSON.parse(out);
        if (!r.is_error && typeof r.result === 'string' && r.result.trim()) return resolve(r.result);
        reject(new Error(`Claude Code: ${String(r.result || r.subtype || 'no answer').slice(0, 300)}`));
      } catch { reject(new Error(`Claude Code stopped with code ${code}: ${(err || out).slice(0, 300)}`)); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  }),
};

const PROVIDERS: Record<string, Provider> = { openai, claude };
const current = (): Provider => {
  const name = (process.env.AI_PROVIDER || 'openai').toLowerCase();
  return Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name]
    : { missing: () => [`AI_PROVIDER (one of: ${Object.keys(PROVIDERS).join(', ')})`], chat: async () => { throw new Error('Unknown AI_PROVIDER'); } };
};
/** Settings that still have to be filled in. Empty means ready. */
export const missingSettings = () => current().missing();
export const chat = (messages: Msg[]) => current().chat(messages);
