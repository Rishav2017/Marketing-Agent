import type { z } from 'zod';
import { q } from './db';
import { chat, missingSettings, type Msg } from './model';

const DAILY_CALLS = 60;
/** An error whose message is written for the user. */
export class Friendly extends Error {}

export function parseJson(text: string): unknown {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('no JSON object found');
  return JSON.parse(text.slice(a, b + 1));
}

/**
 * Ask for JSON, check it, and retry once with the reasons if it fails.
 * `check` returns rule problems. After the retry the answer is returned even if
 * rule problems remain, so the caller must drop whatever breaks a rule.
 */
export async function askJson<T>(userId: string, system: string, input: object, schema: z.ZodType<T>, check?: (v: T) => string[]): Promise<T> {
  const missing = missingSettings();
  if (missing.length) throw new Friendly(`The AI is not set up yet. Add ${missing.join(' and ')} on the server.`);
  const used = await q<{ n: number }>(`select count(*)::int n from ai_calls where user_id=$1 and at > now() - interval '1 day'`, [userId]);
  if (used[0].n >= DAILY_CALLS) throw new Friendly('You have reached today\'s limit for AI requests. Try again tomorrow.');

  const messages: Msg[] = [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }];
  let why = '';
  for (let i = 0; i < 2; i++) {
    await q('insert into ai_calls (user_id) values ($1)', [userId]);
    const text = await chat(messages);
    let value: T | undefined, problems: string[] = [];
    try {
      const r = schema.safeParse(parseJson(text));
      if (r.success) { value = r.data; problems = check?.(r.data) ?? []; }
      else problems = r.error.issues.slice(0, 8).map(x => `${x.path.join('.') || 'top level'}: ${x.message}`);
    } catch (e) { problems = ['Not valid JSON: ' + (e as Error).message]; }
    if (value !== undefined && (!problems.length || i === 1)) return value;
    why = problems.join('; ');
    messages.push({ role: 'assistant', content: text }, { role: 'user', content: `That answer has problems: ${why}. Return the full corrected JSON only.` });
  }
  throw new Error('AI answer was not valid after one retry: ' + why);
}
