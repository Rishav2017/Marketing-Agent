import Link from "next/link";
import { startAudit, startRun, updateOutcomes } from "@/app/actions";
import { ago, DuplicateArticleWarning, Icon, PageHeader, Stat, StatusPill, statusTone } from "@/app/ui";
import { issue } from "@/src/audit/issues";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { getConnection } from "@/src/google/connection";
import { googleSettings } from "@/src/google/settings";
import { OutcomesCard } from "./outcomes";

const UUID = /^[0-9a-f-]{36}$/i;

export const metadata = { title: "Analytics" };
export const dynamic = "force-dynamic";

type Activity = { kind: "article" | "audit"; id: string; title: string; detail: string; status: string; at: Date };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string; duplicate?: string; topic?: string; keyword?: string; competitors?: string; outcomes?: string; search?: string }> }) {
  const { orgId } = await requireSession();
  const { error, duplicate, topic, keyword, competitors, outcomes, search } = await searchParams;
  const again = duplicate && UUID.test(duplicate) ? duplicate : null;
  const { db } = getDeps();

  const d = await db.withOrg(orgId, async (tx) => {
    const [counts] = await tx.query<{ total: number; pending: number; published: number }>(
      `select count(*)::int as total,
              count(*) filter (where status = 'awaiting_approval')::int as pending,
              count(*) filter (where status = 'published')::int as published
         from runs`,
    );
    const runs = await tx.query<{ id: string; topic: string; keyword: string; status: string; created_at: Date }>(
      `select id, topic, keyword, status, created_at from runs order by created_at desc limit 8`,
    );
    const audits = await tx.query<{ id: string; domain: string; status: string; health_score: number | null; pages_crawled: number; created_at: Date }>(
      `select a.id, s.domain, a.status, a.health_score, a.pages_crawled, a.created_at
         from audits a join sites s on s.id = a.site_id order by a.created_at desc limit 8`,
    );
    const latest = audits.find((a) => a.status === "completed");
    const [previous] = latest
      ? await tx.query<{ health_score: number }>(
          `select a.health_score from audits a join sites s on s.id = a.site_id
            where a.status = 'completed' and s.domain = $1 and a.created_at < $2
            order by a.created_at desc limit 1`,
          [latest.domain, latest.created_at],
        )
      : [];
    const issues = latest
      ? await tx.query<{ issue_code: string; severity: string; n: number }>(
          `select issue_code, severity, count(*)::int as n from audit_findings where audit_id = $1
            group by 1, 2 order by case severity when 'error' then 1 when 'warning' then 2 else 3 end, 3 desc`,
          [latest.id],
        )
      : [];
    return { counts, runs, audits, latest, previous, issues };
  });

  const settings = googleSettings();
  const google = settings ? await getConnection(db, orgId) : null;

  const activity: Activity[] = [
    ...d.runs.map((r) => ({ kind: "article" as const, id: r.id, title: r.topic, detail: `Article · ${r.keyword}`, status: r.status, at: r.created_at })),
    ...d.audits.map((a) => ({
      kind: "audit" as const,
      id: a.id,
      title: a.domain,
      detail: a.status === "completed" ? `Site audit · health ${a.health_score} · ${a.pages_crawled} pages` : "Site audit",
      status: a.status,
      at: a.created_at,
    })),
  ]
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .slice(0, 10);

  const working = activity.some((a) => statusTone(a.status) === "working");
  const toFix = d.issues.filter((i) => i.severity !== "notice");
  const openIssues = toFix.reduce((sum, i) => sum + i.n, 0);
  const delta = d.latest && d.previous ? d.latest.health_score! - d.previous.health_score : null;
  const pendingRuns = d.runs.filter((r) => r.status === "awaiting_approval");

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Analytics" }]}
        title="Analytics"
        status={<span className={`pill ${working ? "working" : "good"}`}>{working ? "Working" : "Idle"}</span>}
      >
        <Link className="button secondary" href="/audits">
          Run site audit
        </Link>
        <a className="button" href="#new-article">
          New article
        </a>
      </PageHeader>

      <div className="stats">
        <Stat
          label="Articles"
          hint={`${d.counts.published} published`}
          value={d.counts.total}
          badge={d.counts.pending ? `${d.counts.pending} to approve` : undefined}
          tone="wait"
        />
        <Stat
          label="Site health"
          hint={d.latest ? d.latest.domain : "No audit yet"}
          value={d.latest ? d.latest.health_score : "–"}
          badge={delta ? `${delta > 0 ? "+" : ""}${delta}` : undefined}
          tone={delta && delta < 0 ? "bad" : "good"}
        />
        <Stat label="Issues to fix" hint="Errors and warnings, latest audit" value={d.latest ? openIssues : "–"} />
      </div>

      <div className="grid">
        <div className="col">
          <section className="card">
            <h2>Needs your attention</h2>
            <div className="notes">
              {pendingRuns.slice(0, 2).map((r) => (
                <Link className="note wait" href={`/runs/${r.id}`} key={r.id}>
                  <p>An article is waiting for your approval: {r.topic}</p>
                  <span className="note-link">
                    Review the draft <Icon name="arrow" size={14} />
                  </span>
                </Link>
              ))}
              {d.latest &&
                toFix.slice(0, 4 - Math.min(2, pendingRuns.length)).map((i) => (
                  <Link className={`note ${i.severity === "error" ? "bad" : "wait"}`} href={`/audits/${d.latest!.id}`} key={i.issue_code}>
                    <p>
                      {issue(i.issue_code)?.title ?? i.issue_code} on {i.n} {i.n === 1 ? "page" : "pages"} of {d.latest!.domain}
                    </p>
                    <span className="note-link">
                      Open the report <Icon name="arrow" size={14} />
                    </span>
                  </Link>
                ))}
              {pendingRuns.length === 0 && toFix.length === 0 && (
                <div className="note good">
                  <p>{d.latest ? "Nothing needs you right now." : "Run a site audit to see what to fix first."}</p>
                </div>
              )}
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>Recent activity</h2>
                <p className="muted small">Articles and site audits</p>
              </div>
              <Link href="/articles">All articles</Link>
            </div>
            {activity.length === 0 ? (
              <p className="muted">Nothing yet. Start an article or a site audit.</p>
            ) : (
              <ul className="activity">
                {activity.map((a) => (
                  <li key={a.kind + a.id}>
                    <Link href={a.kind === "article" ? `/runs/${a.id}` : `/audits/${a.id}`}>
                      <span className="avatar soft">
                        <Icon name={a.kind === "article" ? "doc" : "search"} size={16} />
                      </span>
                      <span className="activity-text">
                        <span className="activity-title">{a.title}</span>
                        <span className="muted small">
                          {a.detail} · {ago(a.at)}
                        </span>
                      </span>
                      <StatusPill status={a.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="col">
          <section className="card" id="new-article">
            <h2>New article</h2>
            <p className="muted small">The agent researches, drafts and checks it, then asks for your approval.</p>
            {error && <p className="error">Check the topic, keyword and competitor URLs (at most 3).</p>}
            <form action={startRun} className="stack">
              {again && <DuplicateArticleWarning runId={again} />}
              <label>
                Topic
                <input name="topic" required minLength={3} maxLength={200} placeholder="How to write a content brief" defaultValue={again ? topic : undefined} />
              </label>
              <label>
                Target keyword
                <input name="keyword" required minLength={2} maxLength={100} placeholder="content brief" defaultValue={again ? keyword : undefined} />
              </label>
              <label>
                Competitor URLs <span className="muted">(optional, up to 3)</span>
                <textarea name="competitors" rows={2} placeholder="One per line" defaultValue={again ? competitors : undefined} />
              </label>
              <button type="submit">{again ? "Start anyway" : "Start article"}</button>
            </form>
          </section>

          <section className="card">
            <h2>Audit a site</h2>
            <form action={startAudit} className="inline-form">
              <input name="domain" required placeholder="example.com" aria-label="Website" />
              <button type="submit">Run</button>
            </form>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>Google</h2>
                <p className="muted small">Search Console and Analytics</p>
              </div>
              <Link className="button secondary" href="/google">
                {google ? "Manage" : "Connect"}
              </Link>
            </div>
            <p className={google ? "ok" : "muted"}>{google ? `Connected as ${google.email}` : settings ? "Not connected yet." : "Not set up on this server yet."}</p>
          </section>
        </div>
      </div>
      <OutcomesCard orgId={orgId} update={updateOutcomes} updated={outcomes} search={search} />
    </>
  );
}
