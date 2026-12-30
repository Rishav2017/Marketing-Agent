import { checkPositions, trackKeywords, untrackKeyword } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader, Stat, StatusPill } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { latestCheck, listKeywords, SERP_DEPTH } from "@/src/seo/positions";

export const metadata = { title: "Position Tracking" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "invalid-input": "Enter your domain, such as example.com, and at least one keyword of two characters or more.",
  "no-keywords": "Add at least one keyword before checking positions.",
  limit: "Some keywords were not added: your organisation has reached its keyword limit. Remove one to add another.",
};

export default async function PositionsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { orgId } = await requireSession();
  const { error } = await searchParams;
  const { db, seoMaxKeywords } = getDeps();
  const { keywords, check, site } = await db.withOrg(orgId, async (tx) => ({
    keywords: await listKeywords(tx),
    check: await latestCheck(tx),
    site: (await tx.query<{ domain: string }>(`select domain from sites order by created_at limit 1`))[0]?.domain,
  }));
  const working = check?.status === "queued" || check?.status === "checking";
  const ranked = keywords.filter((k) => typeof k.position === "number");
  const top10 = ranked.filter((k) => k.position! <= 10).length;
  const average = ranked.length ? Math.round(ranked.reduce((n, k) => n + k.position!, 0) / ranked.length) : null;
  const defaultDomain = keywords[0]?.domain ?? site ?? "";

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "SEO" }, { label: "Site Performance" }, { label: "Position Tracking" }]}
        title="Position Tracking"
        status={check && check.status !== "completed" ? <StatusPill status={check.status} /> : undefined}
        sub={
          check
            ? `Last checked ${ago(check.createdAt)} · Google's top ${SERP_DEPTH} results`
            : "Watch where your site stands on Google for the keywords that matter to you."
        }
      >
        {keywords.length > 0 && !working && (
          <form action={checkPositions}>
            <button>Check positions now</button>
          </form>
        )}
      </PageHeader>

      {error && <p className="card error">{ERRORS[error] ?? "Something went wrong."}</p>}
      {working && (
        <section className="card">
          <strong>
            Checking positions: {check!.checked + check!.failed} of {check!.total || keywords.length}
          </strong>
          <p className="muted small">Each keyword is one Google search. The page updates on its own.</p>
          <div className="progress">
            <span style={{ width: `${check!.total ? Math.max(6, Math.round(((check!.checked + check!.failed) / check!.total) * 100)) : 6}%` }} />
          </div>
        </section>
      )}
      {check?.status === "failed" && <p className="card error">The last check did not finish: {check.error ?? "unknown error"}</p>}
      {check?.status === "completed" && check.failed > 0 && (
        <p className="card warn">
          {check.failed} of {check.total} keywords could not be looked up in the last check. Their earlier positions are shown.
        </p>
      )}

      {keywords.length > 0 && (
        <div className="stats">
          <Stat label="Tracked keywords" hint={`Of ${seoMaxKeywords} allowed`} value={keywords.length} />
          <Stat label="In the top 10" hint="Page one of Google" value={<span className="ok">{top10}</span>} />
          <Stat label="Average position" hint="Of keywords that rank" value={average ?? "–"} />
        </div>
      )}

      <section className="card">
        <h2>Keywords</h2>
        {keywords.length === 0 ? (
          <p className="muted">No keywords yet. Add the searches you want your site to be found for.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Keyword</th>
                <th>Site</th>
                <th className="num">Position</th>
                <th className="num">Change</th>
                <th>Ranking page</th>
                <th>Checked</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {keywords.map((k) => {
                const both = typeof k.position === "number" && typeof k.previous === "number";
                const change = both ? k.previous! - k.position! : 0;
                return (
                  <tr key={k.id}>
                    <td>{k.keyword}</td>
                    <td className="muted">{k.domain}</td>
                    <td className="num">
                      {k.position === undefined ? <span className="muted">Not checked</span> : (k.position ?? <span className="muted">Not in top {SERP_DEPTH}</span>)}
                    </td>
                    <td className={`num ${change > 0 ? "ok" : change < 0 ? "error" : "muted"}`}>
                      {change > 0 ? `▲ ${change}` : change < 0 ? `▼ ${-change}` : "–"}
                    </td>
                    <td>
                      {k.url ? (
                        <a href={k.url} target="_blank" rel="noopener noreferrer nofollow" className="cell-url" title={k.url}>
                          {k.url.replace(/^https?:\/\/[^/]+/, "") || "/"}
                        </a>
                      ) : (
                        <span className="muted">–</span>
                      )}
                    </td>
                    <td className="muted">{k.checkedAt ? ago(k.checkedAt) : "–"}</td>
                    <td className="num">
                      <form action={untrackKeyword.bind(null, k.id)}>
                        <button className="icon-btn" title={`Stop tracking “${k.keyword}”`} aria-label={`Stop tracking ${k.keyword}`}>
                          ✕
                        </button>
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>Add keywords</h2>
        <p className="muted small">
          Up to {seoMaxKeywords} keywords. Positions are checked when you ask, and the To Do list reminds you when the last
          check is more than a week old.
        </p>
        <form action={trackKeywords} className="stack">
          <label>
            Your site
            <input name="domain" required placeholder="example.com" defaultValue={defaultDomain} />
          </label>
          <label>
            Keywords <span className="muted">(one per line)</span>
            <textarea name="keywords" required rows={4} placeholder={"ai app builder\nreact native app builder"} />
          </label>
          <button type="submit">Add keywords</button>
        </form>
      </section>
    </>
  );
}
