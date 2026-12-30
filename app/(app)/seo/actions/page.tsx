import Link from "next/link";
import { PageHeader, Stat } from "@/app/ui";
import { issue } from "@/src/audit/issues";
import { requireSession } from "@/src/auth";
import { listProposals, runBrain } from "@/src/brain/proposals";
import { STRIKING } from "@/src/brain/rules";
import { capabilities } from "@/src/capabilities";
import { getDeps } from "@/src/deps";
import { listKeywords } from "@/src/seo/positions";

export const metadata = { title: "Growth Actions" };
export const dynamic = "force-dynamic";

const SEO_CAPABILITIES = ["seo-article", "seo-audit", "seo-domain", "seo-positions"];
const MAX_FIXES = 6;

export default async function GrowthActionsPage() {
  const { orgId } = await requireSession();
  const deps = getDeps();
  const freshScans = await deps.threadResearch.available();
  const d = await deps.db.withOrg(orgId, async (tx) => {
    // One pass of the brain, so the suggestions are about what exists now.
    await runBrain(tx, orgId, capabilities, { now: new Date(), freshScans });
    const [audit] = await tx.query<{ id: string; domain: string; health_score: number | null }>(
      `select a.id, s.domain, a.health_score from audits a join sites s on s.id = a.site_id
        where a.status = 'completed' order by a.completed_at desc limit 1`,
    );
    return {
      suggestions: (await listProposals(tx)).filter((p) => p.status === "proposed" && SEO_CAPABILITIES.includes(p.capability)),
      audit,
      fixes: audit
        ? await tx.query<{ issue_code: string; severity: string; n: number }>(
            `select issue_code, severity, count(*)::int as n from audit_findings
              where audit_id = $1 and severity in ('error', 'warning')
              group by 1, 2 order by case severity when 'error' then 1 else 2 end, 3 desc limit $2`,
            [audit.id, MAX_FIXES],
          )
        : [],
      keywords: await listKeywords(tx),
      approvals: (await tx.query<{ n: number }>(`select count(*)::int as n from runs where status = 'awaiting_approval'`))[0].n,
    };
  });

  const close = d.keywords.filter((k) => typeof k.position === "number" && k.position! >= 4 && k.position! <= STRIKING.to).sort((a, b) => a.position! - b.position!);
  const dropped = d.keywords.filter((k) => typeof k.position === "number" && typeof k.previous === "number" && k.position! > k.previous!);
  const total = d.suggestions.length + d.fixes.length + close.length;

  return (
    <>
      <PageHeader
        crumbs={[{ label: "SEO" }, { label: "Growth Actions" }]}
        title="Growth Actions"
        sub="What to do next to grow your search traffic, drawn from your audits, rankings and the agents' suggestions."
      />

      <div className="stats">
        <Stat label="Suggested by the agents" hint="Start with one click after your review" value={d.suggestions.length} />
        <Stat label="Fixes on your site" hint={d.audit ? `From the latest audit of ${d.audit.domain}` : "Run a site audit to find them"} value={d.fixes.reduce((n, f) => n + f.n, 0)} />
        <Stat label="Keywords close to page one" hint={`Positions 4 to ${STRIKING.to}`} value={close.length} />
      </div>

      {total === 0 && d.approvals === 0 && (
        <section className="card empty">
          <p>Nothing to act on yet. Give the agents something to work from:</p>
          <p>
            <Link className="button" href="/audits">Run a site audit</Link>{" "}
            <Link className="button secondary" href="/seo/positions">Track keywords</Link>{" "}
            <Link className="button secondary" href="/seo/domain">Analyse a competitor</Link>
          </p>
        </section>
      )}

      {d.approvals > 0 && (
        <p className="card warn">
          {d.approvals} {d.approvals === 1 ? "article is" : "articles are"} waiting for your approval. <Link href="/articles">Review {d.approvals === 1 ? "it" : "them"}</Link>
        </p>
      )}

      {d.suggestions.length > 0 && (
        <section className="col">
          <h2>Create and refresh</h2>
          <ul className="today">
            {d.suggestions.map((p) => (
              <li key={p.id} className="today-item">
                <div className="today-text">
                  <strong>{p.title}</strong>
                  <span className="muted small">{p.reason}</span>
                </div>
                <Link className="button" href={`/brain#s-${p.id}`}>
                  Review
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.audit && d.fixes.length > 0 && (
        <section className="col">
          <div className="row">
            <h2>Fix on your site</h2>
            <Link className="small" href={`/audits/${d.audit.id}`}>
              Open the audit of {d.audit.domain} →
            </Link>
          </div>
          <ul className="today">
            {d.fixes.map((f) => {
              const meta = issue(f.issue_code);
              return (
                <li key={f.issue_code} className="today-item">
                  <div className="today-text">
                    <strong>
                      {meta?.title ?? f.issue_code} <span className={`chip ${f.severity === "error" ? "bad" : "medium"}`}>{f.n} {f.n === 1 ? "page" : "pages"}</span>
                    </strong>
                    {meta && <span className="muted small">{meta.fix}</span>}
                  </div>
                  <Link className="button secondary" href={`/audits/${d.audit!.id}`}>
                    See pages
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {(close.length > 0 || dropped.length > 0) && (
        <section className="card">
          <div className="card-head">
            <h2>Rankings to push</h2>
            <Link href="/seo/positions">Position Tracking</Link>
          </div>
          <p className="muted small">
            Keywords already near the top move with the least work: improve the ranking page, link to it from related
            pages, or write a supporting article.
          </p>
          <table>
            <thead>
              <tr>
                <th>Keyword</th>
                <th className="num">Position</th>
                <th>Why it is here</th>
              </tr>
            </thead>
            <tbody>
              {[...new Map([...close, ...dropped].map((k) => [k.id, k])).values()].map((k) => (
                <tr key={k.id}>
                  <td>{k.keyword}</td>
                  <td className="num">{k.position}</td>
                  <td className="muted">
                    {typeof k.previous === "number" && k.position! > k.previous
                      ? `Dropped from ${k.previous}`
                      : k.position! <= 10
                        ? "On page one, not yet in the top 3"
                        : "On page two: close to page one"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
