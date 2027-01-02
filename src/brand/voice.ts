import { z } from "zod";
import type { Tx } from "../db/client";

/**
 * The organisation's voice guide: typed by a person, never taken from the web, versioned.
 * The writing steps read the newest version. Until one is saved, DEFAULT_VOICE stands in.
 */
export const DEFAULT_VOICE = `
- Plain, direct language. Short sentences. No hype words ("revolutionary", "game-changing").
- Speak to the reader as "you". Be practical: every section should help them do something.
- Back claims with specifics. No unsupported superlatives.
- No filler intros or sign-offs.
`.trim();

export const MAX_GUIDE = 4000;
export const MAX_LINES = 12;
export const MAX_LINE = 200;

const clean = (s: string) => s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();
const lines = z
  .array(z.string().transform(clean).pipe(z.string().max(MAX_LINE)))
  .transform((items) => [...new Set(items.filter(Boolean))])
  .pipe(z.array(z.string()).max(MAX_LINES));

export const VoiceInput = z.object({
  // Line breaks are kept: a guide is often a list.
  guide: z
    .string()
    .transform((s) => s.replace(/\r\n/g, "\n").replace(/[^\P{Cc}\n]+/gu, " ").trim())
    .pipe(z.string().min(1).max(MAX_GUIDE)),
  always: lines,
  never: lines,
});
export type VoiceInput = z.infer<typeof VoiceInput>;
export type Voice = VoiceInput & { version: number; savedBy: string; savedAt: Date };

type Row = { version: number; guide: string; always: unknown; never: unknown; saved_by: string; created_at: Date };
const stored = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The organisation's current voice guide (its newest version), or null when none was ever saved. */
export async function loadVoice(tx: Tx): Promise<Voice | null> {
  const [r] = await tx.query<Row>(`select version, guide, always, never, saved_by, created_at from brand_voices order by version desc limit 1`);
  if (!r) return null;
  return { version: r.version, guide: r.guide, always: stored(r.always), never: stored(r.never), savedBy: r.saved_by, savedAt: r.created_at };
}

/** Saves a new version. Earlier versions stay as they were. */
export async function saveVoice(tx: Tx, orgId: string, input: VoiceInput, savedBy: string): Promise<number> {
  const v = VoiceInput.parse(input);
  const [row] = await tx.query<{ version: number }>(
    `insert into brand_voices (org_id, version, guide, always, never, saved_by)
     values ($1, (select coalesce(max(version), 0) + 1 from brand_voices), $2, $3::text::jsonb, $4::text::jsonb, $5)
     returning version`,
    [orgId, v.guide, JSON.stringify(v.always), JSON.stringify(v.never), savedBy.slice(0, 320)],
  );
  return row.version;
}

/** The guide as the writing steps and the brand-voice check read it. */
export function voiceText(voice: Pick<Voice, "guide" | "always" | "never"> | null): string {
  if (!voice) return DEFAULT_VOICE;
  const list = (title: string, items: string[]) => (items.length ? `\n\n${title}:\n${items.map((i) => `- ${i}`).join("\n")}` : "");
  return `${voice.guide}${list("Always", voice.always)}${list("Never", voice.never)}`;
}
