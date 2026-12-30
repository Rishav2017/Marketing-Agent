import Link from "next/link";
import { analyseDomain } from "@/app/actions";
import { ago, PageHeader, Stat } from "@/app/ui";
import { issue } from "@/src/audit/issues";
import { requireSession } from "@/src/auth";
import { listProposals } from "@/src/brain/proposals";
import { getDeps } from "@/src/deps";
import { analysedDomains, loadReport, type DomainReport } from "@/src/seo/domain";
import { latestCheck, listKeywords } from "@/src/seo/positions";
import { fmt } from "./competitive";

export const metadata = { title: "SEO Dashboard" };
export const dynamic = "force-dynamic";

const SEO_CAPABILITIES = ["seo-article", "seo-audit", "seo-domain", "seo-positions"];
const TOP_ACTIONS = 3;
const TOP_KEYWORDS = 6;
const MAX_COMPETITORS = 5;

export default async function SeoDashboard() {
  const { orgId } = await requireSession();
  const d = await getDeps().db.withOrg(orgId, async (tx) => {
    const keywords = await listKeywords(tx);
    const [audit] = await tx.query<{ id: string; domain: string; health_score: number | null; pages_crawled: number; completed_at: Date }>(
      `select a.id, s.domain, a.health_score, a.pages_crawled, a.completed_at from audits a join sites s on s.id = a.site_id
        where a.status = 'completed' order by a.completed_at desc limit 1`,
    );
    // Your site: the one you track keywords for, else the one you audited last.
    const site = keywords[0]?.domain ?? audit?.domain ?? null;
    const others = (await analysedDomains(tx)).filter((domain) => domain !== site).slice(0, MAX_COMPETITORS);
    const reports: DomainReport[] = [];
    for (const domain of others) {
      const report = await loadReport(tx, { domain });
      if (report?.status === "completed" && report.overview) reports.push(report);
    }
    return {
      site,
      keywords,
      audit,
      check: await latestCheck(tx),
      own: site ? await loadReport(tx, { domain: site }) : null,
      competitors: reports,
      severities: audit
        ? await tx.query<{ severity: string; n: number }>(`select severity, count(*)::int as n from audit_findings where audit_id = $1 group by 1`, [audit.id])
        : [],
      fixes: audit
        ? await tx.query<{ issue_code: string; severity: string; n: number }>(
            `select issue_code, severity, count(*)::int as n from audit_findings
              where audit_id = $1 and severity in ('error', 'warning')
              group by 1, 2 order by case severity when 'error' then 1 else 2 end, 3 desc limit $2`,
            [audit.id, TOP_ACTIONS],
          )
        : [],
      suggestions: (await listProposals(tx)).filter((p) => p.status === "proposed" && SEO_CAPABILITIES.includes(p.capability)),
    };
  });

  const overview = d.own?.status === "completed" ? d.own.overview : null;
  const count = (severity: string) => d.severities.find((s) => s.severity === severity)?.n ?? 0;
  const ranked = d.keywords.filter((k) => typeof k.position === "number").sort((a, b) => a.position! - b.position!);
  const top10 = ranked.filter((k) => k.position! <= 10).length;
  const actions = [
    ...d.fixes.map((f) => ({
      key: f.issue_code,
      tag: "Tech issue",
      title: issue(f.issue_code)?.title ?? f.issue_code,
      detail: `${f.n} ${f.n === 1 ? "page" : "pages"} · ${f.severity}`,
      href: `/audits/${d.audit!.id}`,
    })),
    ...d.suggestions.map((p) => ({ key: p.id, tag: "Content", title: p.title, detail: p.reason, href: `/brain#s-${p.id}` })),
  ];
  // One fix first, then suggestions, so the short list is not all of one kind.
  const shown = [...actions.filter((a) => a.tag === "Tech issue").slice(0, 1), ...actions.filter((a) => a.tag === "Content")].slice(0, TOP_ACTIONS);
  const most = Math.max(1, overview?.traffic ?? 0, ...d.competitors.map((c) => c.overview!.traffic));

  return (
    <>
      <PageHeader
        crumbs={[{ label: "SEO" }, { label: "Dashboard" }]}
        title={d.site ? `SEO Dashboard: ${d.site}` : "SEO Dashboard"}
        sub="Where your site stands in search today. Traffic and keyword figures are Google estimates."
      />

      {!d.site && (
        <section className="card empty">
          <p>Nothing to show yet. Start with a site audit, or add the keywords you want to rank for.</p>
          <p>
            <Link className="button" href="/audits">Run a site audit</Link>{" "}
            <Link className="button secondary" href="/seo/positions">Track keywords</Link>
          </p>
        </section>
      )}

      {d.site && (
        <>
          <div className="stats">
            <Stat label="Organic traffic" hint="Estimated visits a month" value={overview ? fmt(overview.traffic) : "–"} />
            <Stat label="Organic keywords" hint="In Google's top 100" value={overview ? fmt(overview.keywords) : "–"} />
            <Stat
              label="Site health"
              hint={d.audit ? `${count("error")} errors · ${count("warning")} warnings` : "No audit yet"}
              value={d.audit?.health_score ?? "–"}
              tone={d.audit && (d.audit.health_score ?? 0) < 70 ? "wait" : "good"}
            />
            <Stat label="Keywords in the top 10" hint={`Of ${d.keywords.length} tracked`} value={d.keywords.length ? <span className="ok">{top10}</span> : "–"} />
          </div>

          {!overview && (
            <section className="card cta">
              <div>
                <h2>See your traffic and keywords</h2>
                <p className="muted small">
                  {d.own?.status === "queued" || d.own?.status === "fetching"
                    ? `Looking up ${d.site}… refresh in a minute.`
                    : `Look up ${d.site} once to fill in organic traffic and ranking keywords. The result is kept for a week.`}
                </p>
              </div>
              {!(d.own?.status === "queued" || d.own?.status === "fetching") && (
                <form action={analyseDomain}>
                  <input type="hidden" name="domain" value={d.site} />
                  <button>Analyse {d.site}</button>
                </form>
              )}
            </section>
          )}

          <h2>Site Performance</h2>
          <div className="grid even">
            <section className="card">
              <div className="card-head">
                <div>
                  <h2>Position Tracking</h2>
                  <span className="muted small">{d.check ? `Checked ${ago(d.check.createdAt)}` : "Not checked yet"}</span>
                </div>
                <Link className="button secondary" href="/seo/positions">
                  View full report
                </Link>
              </div>
              {ranked.length === 0 ? (
                <p className="muted">
                  {d.keywords.length ? "None of your tracked keywords is in Google's top 100 yet." : "No keywords tracked yet."}
                </p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Top keywords</th>
                      <th className="num">Position</th>
                      <th className="num">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.slice(0, TOP_KEYWORDS).map((k) => {
                      const change = typeof k.previous === "number" ? k.previous - k.position! : 0;
                      return (
                        <tr key={k.id}>
                          <td>{k.keyword}</td>
                          <td className="num">{k.position}</td>
                          <td className={`num ${change > 0 ? "ok" : change < 0 ? "error" : "muted"}`}>
                            {change > 0 ? `▲ ${change}` : change < 0 ? `▼ ${-change}` : "–"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>

            <section className="card">
              <div className="card-head">
                <div>
                  <h2>Site Audit</h2>
                  <span className="muted small">{d.audit ? `Updated ${ago(d.audit.completed_at)}` : "Not run yet"}</span>
                </div>
                <Link className="button secondary" href={d.audit ? `/audits/${d.audit.id}` : "/audits"}>
                  {d.audit ? "View full report" : "Run an audit"}
                </Link>
              </div>
              {d.audit ? (
                <div className="dash-facts">
                  <div>
                    <span className="muted small">Site health</span>
                    <strong>{d.audit.health_score ?? "–"}</strong>
                  </div>
                  <div>
                    <span className="muted small">Crawled pages</span>
                    <strong>{fmt(d.audit.pages_crawled)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Errors</span>
                    <strong className="error">{count("error")}</strong>
                  </div>
                  <div>
                    <span className="muted small">Warnings</span>
                    <strong className="warn">{count("warning")}</strong>
                  </div>
                </div>
              ) : (
                <p className="muted">An audit crawls your site and lists what to fix.</p>
              )}
            </section>
          </div>

          <div className="row">
            <h2>Growth Actions</h2>
            <Link className="small" href="/seo/actions">
              View all {actions.length ? actions.length : ""} actions →
            </Link>
          </div>
          {shown.length === 0 ? (
            <p className="card empty">No actions yet. They appear after an audit or a position check.</p>
          ) : (
            <ul className="today">
              {shown.map((a) => (
                <li key={a.key} className="today-item">
                  <div className="today-text">
                    <strong>
                      <span className="chip">{a.tag}</span> {a.title}
                    </strong>
                    <span className="muted small">{a.detail}</span>
                  </div>
                  <Link className="button secondary" href={a.href}>
                    View details
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <h2>Competitors</h2>
          {d.competitors.length === 0 ? (
            <section className="card cta">
              <div>
                <h2>Compare with a competitor</h2>
                <p className="muted small">Analyse a competitor&apos;s domain and it appears here next to yours.</p>
              </div>
              <Link className="button secondary" href="/seo/domain">
                Analyse a competitor
              </Link>
            </section>
          ) : (
            <section className="card">
              <table>
                <thead>
                  <tr>
                    <th>Domain</th>
                    <th>Organic traffic</th>
                    <th className="num">Visits a month</th>
                    <th className="num">Keywords</th>
                  </tr>
                </thead>
                <tbody>
                  {[...(overview ? [{ domain: d.site, overview, you: true }] : []), ...d.competitors.map((c) => ({ domain: c.domain, overview: c.overview!, you: false }))]
                    .sort((a, b) => b.overview.traffic - a.overview.traffic)
                    .map((c) => (
                      <tr key={c.domain}>
                        <td>
                          <Link href={`/seo/domain?d=${c.domain}`}>{c.domain}</Link> {c.you && <span className="chip">You</span>}
                        </td>
                        <td style={{ width: "40%" }}>
                          <div className="bar">
                            <span style={{ width: `${Math.max(1, Math.round((c.overview.traffic / most) * 100))}%` }} />
                          </div>
                        </td>
                        <td className="num">{fmt(c.overview.traffic)}</td>
                        <td className="num">{fmt(c.overview.keywords)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </>
  );
}
