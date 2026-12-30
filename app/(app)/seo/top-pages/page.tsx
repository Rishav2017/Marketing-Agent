import { CompetitiveShell, fmt, loadCompetitive, PageLink, type CompetitiveParams } from "../competitive";

export const metadata = { title: "Top Pages" };
export const dynamic = "force-dynamic";

export default async function TopPagesPage({ searchParams }: { searchParams: CompetitiveParams }) {
  const data = await loadCompetitive(searchParams);
  return (
    <CompetitiveShell view="top-pages" {...data}>
      {(report) => {
        const total = report.pages.reduce((n, p) => n + p.traffic, 0) || 1;
        return report.pages.length === 0 ? (
          <p className="card empty">No page data came back for {report.domain}.</p>
        ) : (
          <section className="card">
            <h2>
              Pages that bring {report.domain} its search traffic <span className="muted">· top {report.pages.length}</span>
            </h2>
            <table>
              <thead>
                <tr>
                  <th>Page</th>
                  <th className="num">Est. traffic</th>
                  <th className="num">Share</th>
                  <th className="num">Keywords</th>
                </tr>
              </thead>
              <tbody>
                {report.pages.map((p) => (
                  <tr key={p.url}>
                    <td><PageLink url={p.url} /></td>
                    <td className="num">{fmt(p.traffic)}</td>
                    <td className="num">{Math.round((p.traffic / total) * 100)}%</td>
                    <td className="num">{fmt(p.keywords)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      }}
    </CompetitiveShell>
  );
}
