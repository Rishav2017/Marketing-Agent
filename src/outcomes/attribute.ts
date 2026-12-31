import type { Tx } from "../db/client";

/**
 * An address in the one form addresses are compared in: https, lowercase host without
 * "www.", no query or fragment, no trailing slash. Null when it is not a web address.
 */
export function normalizeUrl(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 2000 || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `https://${url.hostname.toLowerCase().replace(/^www\./, "")}${path}`.slice(0, 500);
}

export type Attribution =
  | { attribution: "matched"; artifactType: "article"; artifactId: string }
  | { attribution: "ambiguous"; candidates: string[] }
  | { attribution: "no_match" };

/** Published articles by their address. An address two articles share is in here twice. */
export type ArticleIndex = Map<string, string[]>;

export async function loadArticleIndex(tx: Tx): Promise<ArticleIndex> {
  const rows = await tx.query<{ run_id: string; url: string }>(`select run_id, url from publications order by published_at`);
  const index: ArticleIndex = new Map();
  for (const r of rows) {
    const key = normalizeUrl(r.url);
    if (!key) continue;
    const ids = index.get(key) ?? [];
    if (!ids.includes(r.run_id)) ids.push(r.run_id);
    index.set(key, ids);
  }
  return index;
}

/**
 * Which article a measured address belongs to. Exactly one article at that address is a match.
 * None, or more than one, is said as such: the measurement is kept unattributed, never
 * given to the nearest or the newest candidate.
 */
export function attributeUrl(index: ArticleIndex, url: string | null | undefined): Attribution {
  const key = normalizeUrl(url);
  const ids = key ? (index.get(key) ?? []) : [];
  if (ids.length === 1) return { attribution: "matched", artifactType: "article", artifactId: ids[0] };
  return ids.length > 1 ? { attribution: "ambiguous", candidates: ids } : { attribution: "no_match" };
}
