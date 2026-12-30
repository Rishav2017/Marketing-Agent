import Link from "next/link";
import { Stat } from "@/app/ui";
import { CompetitiveShell, fmt, loadCompetitive, PageLink, type CompetitiveParams } from "../competitive";

export const metadata = { title: "Domain Overview" };
export const dynamic = "force-dynamic";

export default async function DomainOverviewPage({ searchParams }: { searchParams: CompetitiveParams }) {
  const data = await loadCompetitive(searchParams);
  return (
    <CompetitiveShell view="domain" {...data}>
      {(report) => {
        const o = report.overview;
        if (!o) return <p className="card empty">Google shows no rankings for {report.domain} in this country yet.</p>;
        const bands = [
          { label: "Top 3", n: o.positions.top3 },
          { label: "4 to 10", n: o.positions.top10 - o.positions.top3 },
          { label: "11 to 20", n: o.positions.top20 - o.positions.top10 },
          { label: "21 to 100", n: o.positions.top100 - o.positions.top20 },
        ];
        const most = Math.max(1, ...bands.map((b) => b.n));
        return (
          <>
            <div className="stats">
              <Stat label="Organic traffic" hint="Estimated visits a month" value={fmt(o.traffic)} />
              <Stat label="Ranking keywords" hint="In Google's top 100" value={fmt(o.keywords)} />
              <Stat label="Traffic value" hint="What it would cost as ads, a month" value={`$${fmt(o.trafficValue)}`} />
            </div>
            <div className="grid">
              <section className="card">
                <h2>Where its keywords rank</h2>
                <div className="col" style={{ gap: 10, marginTop: 12 }}>
                  {bands.map((b) => (
                    <div className="bar-row" key={b.label}>
                      <span>{b.label}</span>
                      <div className="bar">
                        <span style={{ width: `${Math.round((b.n / most) * 100)}%` }} />
                      </div>
                      <span className="pts">{fmt(b.n)}</span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="card">
                <div className="card-head">
                  <h2>Top pages</h2>
                  <Link href={`/seo/top-pages?d=${report.domain}`}>All pages</Link>
                </div>
                {report.pages.length === 0 ? (
                  <p className="muted">No page data came back.</p>
                ) : (
                  <table>
                    <tbody>
                      {report.pages.slice(0, 5).map((p) => (
                        <tr key={p.url}>
                          <td><PageLink url={p.url} /></td>
                          <td className="num">{fmt(p.traffic)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>
            <section className="card">
              <div className="card-head">
                <h2>Top keywords</h2>
                <Link href={`/seo/rankings?d=${report.domain}`}>All {fmt(Math.min(report.keywords.length, report.keywordsTotal ?? 0))} shown</Link>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Keyword</th>
                    <th className="num">Position</th>
                    <th className="num">Searches a month</th>
                    <th className="num">Est. traffic</th>
                  </tr>
                </thead>
                <tbody>
                  {report.keywords.slice(0, 8).map((k) => (
                    <tr key={`${k.keyword}:${k.url}`}>
                      <td>{k.keyword}</td>
                      <td className="num">{k.position}</td>
                      <td className="num">{fmt(k.volume)}</td>
                      <td className="num">{fmt(k.traffic)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        );
      }}
    </CompetitiveShell>
  );
}
