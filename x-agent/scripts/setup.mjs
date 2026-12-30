// Creates .env.local with fresh secrets. Never overwrites an existing file.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
if (fs.existsSync('.env.local')) { console.log('.env.local already exists, nothing changed.'); process.exit(0); }
const hasClaude = spawnSync('claude', ['--version'], { shell: process.platform === 'win32' }).status === 0;
let text = fs.readFileSync('.env.example', 'utf8')
  .replace('ENCRYPTION_KEY=', 'ENCRYPTION_KEY=' + randomBytes(32).toString('base64'))
  .replace('CRON_SECRET=', 'CRON_SECRET=' + randomBytes(24).toString('hex'));
if (hasClaude) text = text.replace('AI_PROVIDER=openai', 'AI_PROVIDER=claude');
fs.writeFileSync('.env.local', text, { mode: 0o600 });
console.log(hasClaude ? 'Created .env.local, using the Claude Code login on this computer. Now run: npm run dev' : 'Created .env.local. Add your AI settings there, then run: npm run dev');
