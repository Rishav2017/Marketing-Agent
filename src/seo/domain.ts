import type { Db, Tx } from "../db/client";
import type { DomainOverview, RankedKeyword, SeoData, TopPage } from "../tools/seo-data";

/** A finished report is reused for this long: looking at it again costs nothing. */
export const REPORT_FRESH_DAYS = 7;
export const KEYWORD_LIMIT = 100;
export const PAGE_LIMIT = 50;

export type DomainReport = {
  id: string;
  domain: string;
  status: "queued" | "fetching" | "completed" | "failed";
  overview: DomainOverview | null;
  keywords: RankedKeyword[];
  keywordsTotal: number | null;
  pages: TopPage[];
  error: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

type Row = {
  id: string;
  domain: string;
  status: DomainReport["status"];
  overview: DomainOverview | null;
  keywords: RankedKeyword[];
  keywords_total: number | null;
  pages: TopPage[];
  error: string | null;
  created_at: Date;
  completed_at: Date | null;
};
const COLUMNS = `id, domain, status, overview, keywords, keywords_total, pages, error, created_at, completed_at`;
const toReport = (r: Row): DomainReport => ({
  id: r.id,
  domain: r.domain,
  status: r.status,
  overview: r.overview,
  keywords: r.keywords ?? [],
  keywordsTotal: r.keywords_total,
  pages: r.pages ?? [],
  error: r.error,
  createdAt: new Date(r.created_at),
  completedAt: r.completed_at ? new Date(r.completed_at) : null,
});

/** A report of this domain that can be shown instead of paying for a new one: in progress, or finished recently. */
export async function reusableReport(tx: Tx, domain: string): Promise<string | null> {
  const [row] = await tx.query<{ id: string }>(
    `select id from domain_reports
      where domain = $1
        and (status in ('queued', 'fetching') or (status = 'completed' and completed_at > now() - make_interval(days => $2)))
      order by created_at desc limit 1`,
    [domain, REPORT_FRESH_DAYS],
  );
  return row?.id ?? null;
}

/** Lookups this organisation started in the past 24 hours. Each one is paid for. */
export async function lookupsToday(tx: Tx): Promise<number> {
  const [row] = await tx.query<{ n: number }>(
    `select count(*)::int as n from domain_reports where created_at > now() - interval '24 hours'`,
  );
  return row.n;
}

/** The report to show: the one asked for by id, else the newest for the domain, else the newest of all. */
export async function loadReport(tx: Tx, want: { id?: string; domain?: string }): Promise<DomainReport | null> {
  const [row] = want.id
    ? await tx.query<Row>(`select ${COLUMNS} from domain_reports where id = $1`, [want.id])
    : want.domain
      ? await tx.query<Row>(`select ${COLUMNS} from domain_reports where domain = $1 order by created_at desc limit 1`, [want.domain])
      : await tx.query<Row>(`select ${COLUMNS} from domain_reports order by created_at desc limit 1`);
  return row ? toReport(row) : null;
}

/** Every domain the organisation has looked up, most recent first. */
export async function analysedDomains(tx: Tx): Promise<string[]> {
  const rows = await tx.query<{ domain: string }>(
    `select domain from domain_reports group by domain order by max(created_at) desc limit 12`,
  );
  return rows.map((r) => r.domain);
}

type Ctx = { db: Db; seoData: SeoData; orgId: string; reportId: string };

/** Fetches the three parts of a report and stores them. Throws if the overview or the keywords cannot be read. */
export async function fetchReport({ db, seoData, orgId, reportId }: Ctx): Promise<void> {
  const [report] = await db.withOrg(orgId, (tx) =>
    tx.query<{ domain: string }>(`update domain_reports set status = 'fetching' where id = $1 returning domain`, [reportId]),
  );
  if (!report) throw new Error(`domain report ${reportId} not found`);

  const [overview, keywords, pages] = await Promise.all([
    seoData.overview(report.domain),
    seoData.rankedKeywords(report.domain, KEYWORD_LIMIT),
    // Top pages are a nice-to-have: a report without them is still a report.
    seoData.topPages(report.domain, PAGE_LIMIT).catch(() => [] as TopPage[]),
  ]);
  await db.withOrg(orgId, (tx) =>
    tx.query(
      `update domain_reports set status = 'completed', overview = $2::text::jsonb, keywords = $3::text::jsonb,
              keywords_total = $4, pages = $5::text::jsonb, completed_at = now()
        where id = $1`,
      [reportId, JSON.stringify(overview), JSON.stringify(keywords.items), keywords.total, JSON.stringify(pages)],
    ),
  );
}

export async function markReportFailed({ db, orgId, reportId }: Pick<Ctx, "db" | "orgId" | "reportId">, error: string) {
  await db.withOrg(orgId, (tx) =>
    tx.query(`update domain_reports set status = 'failed', error = $2 where id = $1`, [reportId, error]),
  );
}
