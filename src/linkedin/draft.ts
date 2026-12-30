import type { LanguageModel } from "ai";
import { draftSchema, writePost as write, type Ask } from "../social/draft";
import { LINKEDIN, TONES, type Tone } from "./channel";

export { LINKEDIN_PROMPT_VERSION, MAX_POST_CHARS, TONE_LABELS, TONES, type Tone } from "./channel";
export type { PostSource } from "../social/draft";
export const isTone = (v: unknown): v is Tone => (TONES as readonly unknown[]).includes(v);

export const LinkedInDraft = draftSchema(LINKEDIN);
export type LinkedInDraft = { angle: string; body: string };

/** Exactly one model call for one LinkedIn post. The model has no tools. */
export const writePost = (source: Parameters<typeof write>[1], ask: Ask, deps: { model: LanguageModel }) => write(LINKEDIN, source, ask, deps);
