import { z } from "zod";
import type { Tx } from "../db/client";
import { parseSubreddit } from "./links";

const term = z.string().trim().min(2).max(80);
const unique = (items: string[]) => [...new Map(items.map((i) => [i.toLowerCase(), i])).values()];

/** What the organisation sells and what to look for. Typed by a person, never taken from the web. */
export const RedditProfile = z
  .object({
    productName: z.string().trim().min(1).max(100),
    description: z.string().trim().min(20).max(1000),
    audience: z.string().trim().max(500).default(""),
    keywords: z.array(term).max(10).transform(unique),
    competitors: z.array(term).max(10).transform(unique),
    subreddits: z
      .array(z.string().transform(parseSubreddit).pipe(z.string()))
      .max(10)
      .transform(unique),
  })
  .refine((p) => p.keywords.length + p.competitors.length > 0, "Add at least one keyword or competitor");
export type RedditProfile = z.infer<typeof RedditProfile>;

/** A textarea with one item per line (commas work too). */
export const listOf = (value: unknown) =>
  String(value ?? "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

type Row = {
  product_name: string;
  description: string;
  audience: string;
  keywords: string[];
  competitors: string[];
  subreddits: string[];
};

export async function loadProfile(tx: Tx): Promise<RedditProfile | null> {
  // RLS leaves at most the caller's own row.
  const [row] = await tx.query<Row>(
    `select product_name, description, audience, keywords, competitors, subreddits from reddit_profiles`,
  );
  if (!row) return null;
  return {
    productName: row.product_name,
    description: row.description,
    audience: row.audience,
    keywords: row.keywords,
    competitors: row.competitors,
    subreddits: row.subreddits,
  };
}

export async function saveProfile(tx: Tx, orgId: string, p: RedditProfile) {
  await tx.query(
    `insert into reddit_profiles (org_id, product_name, description, audience, keywords, competitors, subreddits)
     values ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::text::jsonb)
     on conflict (org_id) do update set
       product_name = excluded.product_name, description = excluded.description, audience = excluded.audience,
       keywords = excluded.keywords, competitors = excluded.competitors, subreddits = excluded.subreddits,
       updated_at = now()`,
    [
      orgId,
      p.productName,
      p.description,
      p.audience,
      JSON.stringify(p.keywords),
      JSON.stringify(p.competitors),
      JSON.stringify(p.subreddits),
    ],
  );
}
