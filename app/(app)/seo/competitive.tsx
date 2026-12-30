import Link from "next/link";
import type { ReactNode } from "react";
import { analyseDomain } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader, StatusPill } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { analysedDomains, loadReport, REPORT_FRESH_DAYS, type DomainReport } from "@/src/seo/domain";

const UUID = /^[0-9a-f-]{36}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export type CompetitiveParams = Promise<{ report?: string; d?: string; error?: string }>;
export const VIEWS = [
  { key: "domain", label: "Domain Overview" },
  { key: "rankings", label: "Organic Rankings" },
  { key: "top-pages", label: "Top Pages" },
] as const;
export type View = (typeof VIEWS)[number]["key"];

const ERRORS: Record<string, string> = {
  "invalid-domain": "Enter a domain such as example.com.",
  "daily-limit": "Your organisation has used its domain lookups for today. Reports you already have stay available.",
};

/** The report the page is about, and the domains to switch between. */
export async function loadCompetitive(searchParams: CompetitiveParams) {
  const { orgId } = await requireSession();
  const { report: id, d, error } = await searchParams;
  const want = id && UUID.test(id) ? { id } : d && DOMAIN.test(d) ? { domain: d } : {};
  const data = await getDeps().db.withOrg(orgId, async (tx) => ({
    report: await loadReport(tx, want),
    domains: await analysedDomains(tx),
  }));
  return { ...data, error: error ? (ERRORS[error] ?? "Something went wrong.") : null };
}

/** Shared top of the three competitive pages: look up a domain, switch domain, switch view. */
export function CompetitiveShell({
  view,
  report,
  domains,
  error,
  children,
}: {
  view: View;
  report: DomainReport | null;
  domains: string[];
  error: string | null;
  children: (report: DomainReport) => ReactNode;
}) {
  const label = VIEWS.find((v) => v.key === view)!.label;
  const working = report?.status === "queued" || report?.status === "fetching";
  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "SEO" }, { label: "Competitive Analysis" }, { label }]}
        title={report ? `${label}: ${report.domain}` : label}
        status={report && report.status !== "completed" ? <StatusPill status={report.status} /> : undefined}
        sub={
          report?.completedAt
            ? `Data from ${ago(report.completedAt)} · Google estimates, not measured traffic · reused for ${REPORT_FRESH_DAYS} days`
            : "Look up your own site or a competitor's: what it ranks for on Google and which pages bring the traffic."
        }
      />

      {error && <p className="card error">{error}</p>}

      <section className="card">
        <form action={analyseDomain} className="inline-form" style={{ marginTop: 0 }}>
          <input name="domain" required placeholder="example.com" aria-label="Domain to analyse" />
          <button type="submit">Analyse</button>
        </form>
        {domains.length > 0 && (
          <nav className="tabs" aria-label="Analysed domains" style={{ marginTop: 12 }}>
            {domains.map((d) => (
              <Link key={d} href={`/seo/${view}?d=${d}`} className={`tab${d === report?.domain ? " active" : ""}`}>
                {d}
              </Link>
            ))}
          </nav>
        )}
      </section>

      {report && (
        <nav className="tabs" aria-label="View">
          {VIEWS.map((v) => (
            <Link key={v.key} href={`/seo/${v.key}?d=${report.domain}`} className={`tab${v.key === view ? " active" : ""}`} aria-current={v.key === view ? "page" : undefined}>
              {v.label}
            </Link>
          ))}
        </nav>
      )}

      {!report && <p className="card empty">No domain analysed yet. Enter one above to start.</p>}
      {working && (
        <section className="card">
          <strong>Looking up {report!.domain}…</strong>
          <p className="muted small">This usually takes under a minute. The page updates on its own.</p>
          <div className="progress">
            <span style={{ width: "30%" }} />
          </div>
        </section>
      )}
      {report?.status === "failed" && (
        <p className="card error">The lookup of {report.domain} did not finish: {report.error ?? "unknown error"}. Enter the domain again to retry.</p>
      )}
      {report?.status === "completed" && children(report)}
    </>
  );
}

export const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : n.toLocaleString("en-US"));

/** A page address shown as its path, linking out. The address is text from the web. */
export function PageLink({ url }: { url: string }) {
  let path = url;
  try {
    const u = new URL(url);
    path = u.pathname + u.search || "/";
  } catch {
    // Shown as it came.
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="cell-url" title={url}>
      {path}
    </a>
  );
}
