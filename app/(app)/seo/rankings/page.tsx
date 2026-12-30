import { CompetitiveShell, fmt, loadCompetitive, PageLink, type CompetitiveParams } from "../competitive";

export const metadata = { title: "Organic Rankings" };
export const dynamic = "force-dynamic";

export default async function OrganicRankingsPage({ searchParams }: { searchParams: CompetitiveParams }) {
  const data = await loadCompetitive(searchParams);
  return (
    <CompetitiveShell view="rankings" {...data}>
      {(report) =>
        report.keywords.length === 0 ? (
          <p className="card empty">Google shows no ranking keywords for {report.domain} in this country yet.</p>
        ) : (
          <section className="card">
            <h2>
              Keywords {report.domain} ranks for{" "}
              <span className="muted">
                · top {report.keywords.length} by traffic of {fmt(report.keywordsTotal)}
              </span>
            </h2>
            <table>
              <thead>
                <tr>
                  <th>Keyword</th>
                  <th className="num">Position</th>
                  <th className="num">Change</th>
                  <th className="num">Searches a month</th>
                  <th className="num">Difficulty</th>
                  <th className="num">Est. traffic</th>
                  <th>Page</th>
                </tr>
              </thead>
              <tbody>
                {report.keywords.map((k) => {
                  const change = k.previousPosition ? k.previousPosition - k.position : 0;
                  return (
                    <tr key={`${k.keyword}:${k.url}`}>
                      <td>{k.keyword}</td>
                      <td className="num">{k.position}</td>
                      <td className={`num ${change > 0 ? "ok" : change < 0 ? "error" : "muted"}`}>
                        {change > 0 ? `▲ ${change}` : change < 0 ? `▼ ${-change}` : "–"}
                      </td>
                      <td className="num">{fmt(k.volume)}</td>
                      <td className="num">{fmt(k.difficulty)}</td>
                      <td className="num">{fmt(k.traffic)}</td>
                      <td><PageLink url={k.url} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        )
      }
    </CompetitiveShell>
  );
}
