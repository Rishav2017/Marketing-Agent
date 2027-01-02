import type { Tx } from "../db/client";
import { loadStrategy, type Strategy } from "../strategy/strategy";
import { loadPast, type MemoryChannel, type Past } from "./memory";
import { loadVoice, voiceText } from "./voice";

/**
 * What a writing step knows about the brand, read from the stores in one place:
 * the voice guide, who the organisation sells to, its positioning, and what it tried before.
 * All of it is typed by the organisation or built by code from its own records.
 */
export type Brand = {
  voice: string;
  /** Null while the built-in guide stands in. */
  voiceVersion: number | null;
  audience: string;
  positioning: string;
  past: Past | null;
};

/**
 * Who the organisation sells to. The strategy is the one source; the audience line of the
 * product profile is used only until a strategy says who that is.
 */
export function audienceOf(strategy: Pick<Strategy, "audienceRole" | "audienceCompany" | "audienceProblem"> | null, profileAudience = ""): string {
  const parts = strategy
    ? [strategy.audienceRole && `Role: ${strategy.audienceRole}`, strategy.audienceCompany && `Company: ${strategy.audienceCompany}`, strategy.audienceProblem && `Main problem: ${strategy.audienceProblem}`].filter(Boolean)
    : [];
  return parts.length ? parts.join(". ") : profileAudience;
}

export async function loadBrand(tx: Tx, opts: { channel?: MemoryChannel; profileAudience?: string } = {}): Promise<Brand> {
  const voice = await loadVoice(tx);
  const strategy = await loadStrategy(tx);
  return {
    voice: voiceText(voice),
    voiceVersion: voice?.version ?? null,
    audience: audienceOf(strategy, opts.profileAudience),
    positioning: strategy?.positioning ?? "",
    past: opts.channel ? await loadPast(tx, opts.channel) : null,
  };
}
