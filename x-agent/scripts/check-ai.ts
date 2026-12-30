// Run after changing the AI: npm run check:ai
import { chat, missingSettings } from '../lib/model.ts';
const missing = missingSettings();
if (missing.length) { console.error('Fill in .env.local first: ' + missing.join(', ')); process.exit(1); }
const t = Date.now();
try {
  const text = await chat([{ role: 'system', content: 'Return only JSON.' }, { role: 'user', content: 'Return {"ok": true, "color": "<any color>"}' }]);
  JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  console.log(`Works. Provider: ${process.env.AI_PROVIDER || 'openai'}, model: ${process.env.AI_MODEL || 'default'}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
} catch (e) { console.error('Does not work: ' + (e as Error).message); process.exit(1); }
