import Link from "next/link";
import { ago, PageHeader, StatusPill } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";

export const metadata = { title: "Articles" };
export const dynamic = "force-dynamic";

type RunRow = { id: string; topic: string; keyword: string; status: string; created_at: Date };

export default async function ArticlesPage() {
  const { orgId } = await requireSession();
  const runs = await getDeps().db.withOrg(orgId, (tx) =>
    tx.query<RunRow>(`select id, topic, keyword, status, created_at from runs order by created_at desc limit 100`),
  );
  return (
    <>
      <PageHeader crumbs={[{ label: "SEO agent", href: "/" }, { label: "Articles" }]} title="Articles" sub={`${runs.length} ${runs.length === 1 ? "article" : "articles"}`}>
        <Link className="button" href="/analytics#new-article">
          New article
        </Link>
      </PageHeader>
      <section className="card">
        {runs.length === 0 ? (
          <p className="muted">No articles yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Topic</th>
                <th>Keyword</th>
                <th>Status</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/runs/${r.id}`}>{r.topic}</Link>
                  </td>
                  <td>{r.keyword}</td>
                  <td>
                    <StatusPill status={r.status} />
                  </td>
                  <td className="muted">{ago(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
