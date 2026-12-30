import { z } from 'zod';

export const ONE = ['one_line', 'audience', 'problem', 'result', 'difference', 'voice'] as const;
export const MANY = ['features', 'pricing', 'proof', 'recent_news', 'topics', 'avoid', 'what_works'] as const;
export type Key = (typeof ONE)[number] | (typeof MANY)[number];
export const LABEL: Record<Key, string> = {
  one_line: 'In one line', audience: 'Who it is for', problem: 'The problem', result: 'The result', difference: 'What makes it different', voice: 'Your voice',
  features: 'Features', pricing: 'Pricing', proof: 'Proof', recent_news: 'Recent news', topics: 'Topics your audience cares about', avoid: 'Claims to avoid', what_works: 'Posts that worked best',
};

const fact = z.object({ value: z.string().min(1).max(1500), source: z.string().nullish().transform(s => s || ''), needs_review: z.boolean().nullish().transform(Boolean) });
const one = fact.nullish().transform(v => v ?? null);
const many = z.array(fact).max(20).nullish().transform(v => v ?? []);
const strings = z.array(z.string()).nullish().transform(v => v ?? []);
export const profileSchema = z.object({
  one_line: one, audience: one, problem: one, result: one, difference: one, voice: one,
  features: many.transform(v => v.slice(0, 8)), pricing: many, proof: many, recent_news: many, topics: many.transform(v => v.slice(0, 10)), avoid: many, what_works: many,
  missing: strings, optional_questions: strings.transform(v => v.slice(0, 3)),
});

export type Item = { value: string; source: string; needs_review: boolean; by?: 'confirmed' | 'edited' };
export type Profile = Record<(typeof ONE)[number], Item | null> & Record<(typeof MANY)[number], Item[]> & { missing: string[]; optional_questions: string[] };

export const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');
export const removedKey = (k: string, value: string) => `${k}:${value.trim().toLowerCase().replace(/\s+/g, ' ')}`;

/** Facts that need a person's eye get marked here, whatever the AI marked. */
export function guard(p: Profile, sources: string[]): Profile {
  const known = new Set([...sources, 'PAST_POSTS', 'X_PROFILE', 'USER_NOTES']);
  const fix = (k: Key, i: Item): Item => {
    // Advice, not claims: there is nothing to confirm.
    if (i.source === 'USER_NOTES' || k === 'voice' || k === 'what_works' || k === 'topics' || k === 'avoid') return { ...i, needs_review: false };
    return { ...i, needs_review: i.needs_review || k === 'pricing' || k === 'proof' || /\p{N}/u.test(i.value) || !known.has(i.source) };
  };
  const out = { ...p };
  for (const k of ONE) out[k] = p[k] && fix(k, p[k]!);
  for (const k of MANY) out[k] = p[k].map(i => fix(k, i));
  return out;
}

/** A refresh never undoes the user's work: edits stay, removed items stay removed, confirmed facts stay confirmed while unchanged. */
export function merge(old: Profile | null, fresh: Profile, removed: string[]): Profile {
  if (!old) return fresh;
  const out = { ...fresh };
  for (const k of ONE) {
    const o = old[k], f = fresh[k];
    if (o?.by === 'edited') out[k] = o;
    else if (o?.by === 'confirmed' && f && same(o.value, f.value)) out[k] = o;
    else if (f && removed.includes(removedKey(k, f.value))) out[k] = null;
  }
  for (const k of MANY) {
    const mine = old[k].filter(i => i.by === 'edited');
    const rest = fresh[k]
      .filter(f => !removed.includes(removedKey(k, f.value)) && !mine.some(m => same(m.value, f.value)))
      .map(f => old[k].find(o => o.by === 'confirmed' && same(o.value, f.value)) ?? f);
    out[k] = [...mine, ...rest];
  }
  return out;
}
