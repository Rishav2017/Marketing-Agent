import type { Tx } from "../db/client";
import type { GaReportRequest, GaRow } from "../google/analytics";
import type { GscQuery, GscRow } from "../google/search-console";
import { attributeUrl, loadArticleIndex, normalizeUrl } from "./attribute";
import { recordOutcomes, targetOf, type OutcomeInput } from "./store";

/** The two Google reads, already bound to the organisation's own sign-in. Given, so this file never holds a token. */
export type SearchReaders = {
  gsc(siteUrl: string, query: GscQuery): Promise<GscRow[]>;
  ga(propertyId: string, req: GaReportRequest): Promise<GaRow[]>;
};

export type SearchReport = { written: number; unattributed: number; sites: number; failed: string[] };

/** Most page-days read per site per run. More than this is left for the next run rather than read without end. */
const ROW_LIMIT = 5000;

/**
 * Stores, per page per day, what Search Console and Analytics measured for each linked site:
 * clicks, impressions and average position from search, and visits from search.
 * A page that is one article's address is that article's outcome. A page that is no article's,
 * or the address of several, is kept unattributed under its address.
 * Read-only towards Google. `from` and `to` are YYYY-MM-DD.
 */
export async function collectSearchOutcomes(tx: Tx, orgId: string, readers: SearchReaders, range: { from: string; to: string }): Promise<SearchReport> {
  const sites = await tx.query<{ domain: string; gsc_site_url: string | null; ga_property_id: string | null }>(
    `select domain, gsc_site_url, ga_property_id from sites where gsc_site_url is not null or ga_property_id is not null`,
  );
  const index = await loadArticleIndex(tx);
  const rows: OutcomeInput[] = [];
  const report: SearchReport = { written: 0, unattributed: 0, sites: sites.length, failed: [] };
  const place = (address: string) => targetOf(attributeUrl(index, address), `url:${address}`);

  for (const site of sites) {
    try {
      if (site.gsc_site_url) {
        const found = await readers.gsc(site.gsc_site_url, { startDate: range.from, endDate: range.to, dimensions: ["date", "page"], rowLimit: ROW_LIMIT });
        for (const r of found) {
          const [day, page] = r.keys;
          const address = normalizeUrl(page);
          if (!address || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) continue;
          const { target, detail } = place(address);
          const base = { target, day, source: "search_console" as const, detail: { ...detail, url: address } };
          rows.push({ ...base, metric: "search_clicks", value: r.clicks });
          rows.push({ ...base, metric: "search_impressions", value: r.impressions });
          // An average position only means something on a day the page was shown.
          if (r.impressions > 0) rows.push({ ...base, metric: "search_position", value: r.position });
        }
      }
      if (site.ga_property_id) {
        const found = await readers.ga(site.ga_property_id, { startDate: range.from, endDate: range.to, dimensions: ["date", "pagePath"], metrics: ["sessions"], organicOnly: true, limit: ROW_LIMIT });
        for (const r of found) {
          const [date, path] = r.dimensions;
          // Analytics writes days as YYYYMMDD and pages as paths on the site's own domain.
          const day = /^\d{8}$/.test(date ?? "") ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : null;
          const address = path?.startsWith("/") ? normalizeUrl(`https://${site.domain}${path.split("?")[0]}`) : null;
          if (!day || !address) continue;
          const { target, detail } = place(address);
          rows.push({ target, metric: "sessions", day, source: "analytics", value: r.metrics[0] ?? 0, detail: { ...detail, url: address } });
        }
      }
    } catch (err) {
      // One site's failure (no access, quota) does not stop the others. Google's message names no secret.
      report.failed.push(`${site.domain}: ${String((err as Error)?.message ?? err).slice(0, 160)}`);
    }
  }
  report.written = await recordOutcomes(tx, orgId, rows);
  report.unattributed = rows.filter((r) => "unattributed" in r.target).length;
  return report;
}
