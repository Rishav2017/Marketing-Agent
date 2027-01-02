import { z } from "zod";
import type { Tx } from "../db/client";

/**
 * The strategy sits above the capability registry: one record per organisation, versioned.
 * It is an input to the brain's rules. It never starts an agent and no agent reads another's
 * work through it; every piece of work is still a proposal a person approves.
 */
export const CHANNELS = ["seo", "reddit", "linkedin", "facebook", "x", "ads"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<Channel, string> = { seo: "SEO", reddit: "Reddit", linkedin: "LinkedIn", facebook: "Facebook", x: "X", ads: "Ads" };

export const GOALS = {
  search_traffic: "More visitors from search",
  signups: "More signups",
  awareness: "More people who know the product",
  community: "A presence in communities",
  thought_leadership: "Be known for expertise",
} as const;
export type Goal = keyof typeof GOALS;
export const isGoal = (v: unknown): v is Goal => typeof v === "string" && Object.hasOwn(GOALS, v);

const share = z.number().int().min(0).max(100);
export const Split = z
  .object({ seo: share, reddit: share, linkedin: share, facebook: share, x: share, ads: share })
  .refine((s) => CHANNELS.reduce((sum, c) => sum + s[c], 0) === 100, "The shares must add up to 100.");
export type Split = z.infer<typeof Split>;

const line = (max: number) => z.string().transform((s) => s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim()).pipe(z.string().max(max));
export const StrategyInput = z.object({
  goal: z.enum(Object.keys(GOALS) as [Goal, ...Goal[]]),
  target: line(200),
  split: Split,
  audienceRole: line(300),
  audienceCompany: line(300),
  audienceProblem: line(300),
  positioning: line(600),
});
export type StrategyInput = z.infer<typeof StrategyInput>;

export type Strategy = StrategyInput & { version: number; brandVoiceRef: string | null; savedBy: string; savedAt: Date };

type Row = {
  version: number;
  goal: Goal;
  target: string;
  split: Split;
  audience_role: string;
  audience_company: string;
  audience_problem: string;
  positioning: string;
  brand_voice_ref: string | null;
  saved_by: string;
  created_at: Date;
};

/** The organisation's current strategy (its newest version), or null when none was ever saved. */
export async function loadStrategy(tx: Tx): Promise<Strategy | null> {
  const [r] = await tx.query<Row>(
    `select version, goal, target, split, audience_role, audience_company, audience_problem, positioning, brand_voice_ref, saved_by, created_at
       from strategies order by version desc limit 1`,
  );
  if (!r) return null;
  const split = Split.safeParse(r.split);
  if (!split.success) return null; // A stored split that no longer adds up guides nothing.
  return {
    version: r.version,
    goal: r.goal,
    target: r.target,
    split: split.data,
    audienceRole: r.audience_role,
    audienceCompany: r.audience_company,
    audienceProblem: r.audience_problem,
    positioning: r.positioning,
    brandVoiceRef: r.brand_voice_ref,
    savedBy: r.saved_by,
    savedAt: r.created_at,
  };
}

/** Saves a new version. Earlier versions stay as they were. */
export async function saveStrategy(tx: Tx, orgId: string, input: StrategyInput, savedBy: string): Promise<number> {
  const s = StrategyInput.parse(input);
  const [row] = await tx.query<{ version: number }>(
    // brand_voice_ref notes which voice guide was current when this strategy was saved.
    `insert into strategies (org_id, version, goal, target, split, audience_role, audience_company, audience_problem, positioning, saved_by, brand_voice_ref)
     values ($1, (select coalesce(max(version), 0) + 1 from strategies), $2, $3, $4::text::jsonb, $5, $6, $7, $8, $9,
             (select 'v' || max(version) from brand_voices))
     returning version`,
    [orgId, s.goal, s.target, JSON.stringify(s.split), s.audienceRole, s.audienceCompany, s.audienceProblem, s.positioning, savedBy.slice(0, 320)],
  );
  return row.version;
}
