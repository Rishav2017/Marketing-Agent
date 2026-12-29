import { googleJson } from "./api";

export type GscSite = { siteUrl: string; permissionLevel: string };

export type GscRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };

export type GscQuery = {
  startDate: string; // YYYY-MM-DD
  endDate: string;
  dimensions: ("query" | "page" | "date" | "country" | "device")[];
  rowLimit?: number;
  startRow?: number;
};

const BASE = "https://www.googleapis.com/webmasters/v3";

/** Search Console properties the connected account can read. */
export async function listGscSites(accessToken: string, doFetch?: typeof fetch): Promise<GscSite[]> {
  const res = await googleJson<{ siteEntry?: GscSite[] }>(accessToken, `${BASE}/sites`, undefined, doFetch);
  return (res.siteEntry ?? []).filter((s) => s.permissionLevel !== "siteUnverifiedUser");
}

/** Search performance rows (clicks, impressions, CTR, position) for a property. */
export async function queryGsc(accessToken: string, siteUrl: string, query: GscQuery, doFetch?: typeof fetch): Promise<GscRow[]> {
  const res = await googleJson<{ rows?: GscRow[] }>(
    accessToken,
    `${BASE}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    { rowLimit: 1000, ...query },
    doFetch,
  );
  return res.rows ?? [];
}

/**
 * The property that covers a domain, preferring a domain property
 * ("sc-domain:example.com") over a URL-prefix one.
 */
export function matchGscSite(sites: GscSite[], domain: string): GscSite | undefined {
  const bare = domain.toLowerCase().replace(/^www\./, "");
  const host = (siteUrl: string) => {
    if (siteUrl.startsWith("sc-domain:")) return siteUrl.slice("sc-domain:".length).toLowerCase();
    try {
      return new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return "";
    }
  };
  const candidates = sites.filter((s) => host(s.siteUrl) === bare);
  return (
    candidates.find((s) => s.siteUrl.startsWith("sc-domain:")) ??
    candidates.find((s) => s.siteUrl.startsWith("https://")) ??
    candidates[0]
  );
}
