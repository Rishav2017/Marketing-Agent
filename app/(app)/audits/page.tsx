import Link from "next/link";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { startAudit } from "@/app/actions";
import { ago, PageHeader, StatusPill } from "@/app/ui";

export const metadata = { title: "Site audits" };
export const dynamic = "force-dynamic";

type Row = { id: string; domain: string; status: string; health_score: number | null; pages_crawled: number; created_at: Date };

export default async function AuditsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { orgId } = await requireSession();
  const { error } = await searchParams;
  const audits = await getDeps().db.withOrg(orgId, (tx) =>
    tx.query<Row>(
      `select a.id, s.domain, a.status, a.health_score, a.pages_crawled, a.created_at
         from audits a join sites s on s.id = a.site_id order by a.created_at desc limit 50`,
    ),
  );

  return (
    <>
      <PageHeader crumbs={[{ label: "SEO agent", href: "/" }, { label: "Site audits" }]} title="Site audits" sub="Crawl a site and get a prioritised list of what to fix." />

      <section className="card">
        <h2>New audit</h2>
        {error && <p className="error">Enter a domain such as example.com.</p>}
        <form action={startAudit} className="inline-form">
          <input name="domain" required placeholder="example.com" aria-label="Website" />
          <button type="submit">Run audit</button>
        </form>
      </section>

      <section className="card">
        <h2>Audits</h2>
        {audits.length === 0 ? (
          <p className="muted">No audits yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Site</th>
                <th>Status</th>
                <th>Health</th>
                <th>Pages</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link href={`/audits/${a.id}`}>{a.domain}</Link>
                  </td>
                  <td>
                    <StatusPill status={a.status} />
                  </td>
                  <td>{a.health_score ?? "–"}</td>
                  <td>{a.pages_crawled}</td>
                  <td className="muted">{ago(a.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
