import Link from "next/link";
import { ago, PageHeader, StatusPill } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { withoutCommunity } from "@/src/reddit/text";

export const metadata = { title: "Library" };
export const dynamic = "force-dynamic";

const LATEST = 6;

export default async function LibraryPage() {
  const { orgId } = await requireSession();
  const d = await getDeps().db.withOrg(orgId, async (tx) => ({
    articles: await tx.query<{ id: string; topic: string; status: string; created_at: Date }>(
      `select id, topic, status, created_at from runs order by created_at desc limit $1`,
      [LATEST],
    ),
    audits: await tx.query<{ id: string; domain: string; status: string; health_score: number | null; created_at: Date }>(
      `select a.id, s.domain, a.status, a.health_score, a.created_at
         from audits a join sites s on s.id = a.site_id order by a.created_at desc limit $1`,
      [LATEST],
    ),
    threads: await tx.query<{ id: string; url: string; title: string; subreddit: string | null; score: number }>(
      `select id, url, title, subreddit, score from reddit_threads
        where is_opportunity and score is not null and status <> 'dismissed' order by score desc, last_seen_at desc limit $1`,
      [LATEST],
    ),
    posts: await tx.query<{ id: string; angle: string; status: string; post_url: string | null; created_at: Date }>(
      `select id, angle, status, post_url, created_at from linkedin_posts
        where status in ('approved', 'posted') order by coalesce(decided_at, created_at) desc limit $1`,
      [LATEST],
    ),
    counts: (
      await tx.query<{ articles: number; audits: number; threads: number; posts: number }>(
        `select (select count(*) from runs)::int as articles, (select count(*) from audits)::int as audits,
                (select count(*) from reddit_threads)::int as threads,
                (select count(*) from linkedin_posts where status in ('approved', 'posted'))::int as posts`,
      )
    )[0],
  }));

  return (
    <>
      <PageHeader crumbs={[{ label: "Library" }]} title="Library" sub="Everything your agents have produced, newest first." />
      <div className="tiles wide">
        <section className="card">
          <div className="card-head">
            <h2>
              Articles <span className="muted">· {d.counts.articles}</span>
            </h2>
            <Link href="/articles">All articles</Link>
          </div>
          {d.articles.length === 0 ? (
            <p className="muted">No articles yet.</p>
          ) : (
            <ul className="lib">
              {d.articles.map((a) => (
                <li key={a.id}>
                  <Link href={`/runs/${a.id}`}>{a.topic}</Link>
                  <div className="lib-meta">
                    <StatusPill status={a.status} />
                    <span className="muted small">{ago(a.created_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>
              Site audits <span className="muted">· {d.counts.audits}</span>
            </h2>
            <Link href="/audits">All audits</Link>
          </div>
          {d.audits.length === 0 ? (
            <p className="muted">No audits yet.</p>
          ) : (
            <ul className="lib">
              {d.audits.map((a) => (
                <li key={a.id}>
                  <Link href={`/audits/${a.id}`}>
                    {a.domain}
                    {a.health_score !== null && <span className="muted"> · health {a.health_score}</span>}
                  </Link>
                  <div className="lib-meta">
                    <StatusPill status={a.status} />
                    <span className="muted small">{ago(a.created_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>
              Reddit threads <span className="muted">· {d.counts.threads}</span>
            </h2>
            <Link href="/reddit">All threads</Link>
          </div>
          {d.threads.length === 0 ? (
            <p className="muted">No threads found yet.</p>
          ) : (
            <ul className="lib">
              {d.threads.map((t) => (
                <li key={t.id}>
                  <a href={t.url} target="_blank" rel="noopener noreferrer nofollow">
                    {withoutCommunity(t.title)}
                  </a>
                  <div className="lib-meta">
                    <span className="chip sub">{t.subreddit ? `r/${t.subreddit}` : "Reddit"}</span>
                    <span className="muted small">Score {t.score}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>
              LinkedIn posts <span className="muted">· {d.counts.posts}</span>
            </h2>
            <Link href="/linkedin?show=approved">All posts</Link>
          </div>
          {d.posts.length === 0 ? (
            <p className="muted">No approved posts yet.</p>
          ) : (
            <ul className="lib">
              {d.posts.map((p) => (
                <li key={p.id}>
                  {p.post_url ? (
                    <a href={p.post_url} target="_blank" rel="noopener noreferrer">
                      {p.angle}
                    </a>
                  ) : (
                    <Link href={`/linkedin?show=${p.status}`}>{p.angle}</Link>
                  )}
                  <div className="lib-meta">
                    <StatusPill status={p.status} />
                    <span className="muted small">{ago(p.created_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
