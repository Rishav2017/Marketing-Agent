import Link from "next/link";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { env } from "@/src/env";
import { loadProfile } from "@/src/reddit/profile";
import { FRESH_UNAVAILABLE, MAX_SCORED } from "@/src/reddit/run";
import { buildSearches } from "@/src/reddit/searches";
import { saveRedditProfile, startRedditScan } from "@/app/actions";
import { ago, PageHeader, Stat, StatusPill } from "@/app/ui";
import { FAIR, STRONG, THREAD_COLUMNS, ThreadCard, type ThreadRow } from "./thread-card";

export const dynamic = "force-dynamic";

type Scan = { id: string; kind: string; status: string; threads_found: number; strong: number; fair: number; created_at: Date };

const ERRORS: Record<string, string> = {
  "invalid-profile":
    "Check the profile: a product name, a description of at least 20 characters, and at least one keyword or competitor. Up to 10 of each, and subreddits written like r/smallbusiness.",
  "no-profile": "Save the profile first, so there is something to search for.",
  "invalid-input": "That scan could not be started.",
  "fresh-unavailable": FRESH_UNAVAILABLE,
  "daily-limit": "Your organisation has used its new-thread searches for today. Try again tomorrow; ranking scans still work.",
};
const TOP = 6;

export default async function RedditPage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const { orgId } = await requireSession();
  const { error, saved } = await searchParams;
  const { profile, scans, best, totals } = await getDeps().db.withOrg(orgId, async (tx) => ({
    profile: await loadProfile(tx),
    scans: await tx.query<Scan>(
      `select s.id, s.kind, s.status, s.threads_found, s.created_at,
              count(distinct t.id) filter (where t.is_opportunity and t.score >= $1)::int as strong,
              count(distinct t.id) filter (where t.is_opportunity and t.score >= $2 and t.score < $1)::int as fair
         from reddit_scans s
         left join reddit_findings f on f.scan_id = s.id
         left join reddit_threads t on t.id = f.thread_id
        group by s.id order by s.created_at desc limit 20`,
      [STRONG, FAIR],
    ),
    best: await tx.query<ThreadRow>(
      `select ${THREAD_COLUMNS} from reddit_threads t
        where t.is_opportunity and t.score >= $1
        order by t.score desc, t.posted_at desc nulls last limit $2`,
      [FAIR, TOP],
    ),
    totals: (
      await tx.query<{ threads: number; strong: number; fair: number }>(
        `select count(*)::int as threads,
                count(*) filter (where is_opportunity and score >= $1)::int as strong,
                count(*) filter (where is_opportunity and score >= $2 and score < $1)::int as fair
           from reddit_threads`,
        [STRONG, FAIR],
      )
    )[0],
  }));
  const searches = profile ? buildSearches(profile) : [];
  const sample = env().MARKIE_RESEARCH_PROVIDER === "stub";
  const freshAvailable = await getDeps().threadResearch.available();
  const running = scans.find((s) => ["queued", "searching", "scoring"].includes(s.status));
  const latestDone = scans.find((s) => s.status === "completed");
  const editOpen = !profile || error === "invalid-profile";

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Reddit agent", href: "/reddit" }, { label: "Threads" }]}
        title="Reddit threads"
        sub="Finds Reddit threads where people ask about what you sell, and scores each one. Nothing is posted."
      />

      {error && error !== "invalid-profile" && <p className="card error">{ERRORS[error] ?? "Something went wrong."}</p>}
      {saved && !error && <p className="card ok">Profile saved.</p>}

      {profile && (
        <section className="card cta">
          <div>
            <h2>Find threads for {profile.productName}</h2>
            <p className="muted small">
              {searches.length} {searches.length === 1 ? "search" : "searches"} from {profile.keywords.length} keywords,{" "}
              {profile.competitors.length} competitors and {profile.subreddits.length} subreddits. Up to {MAX_SCORED} threads are
              rated per scan; it takes a few minutes.
              {sample && " This server is set to sample data, so ranking threads will be made-up examples."}
              {!freshAvailable && " New-thread scans are not available on this server at the moment."}
            </p>
          </div>
          {running ? (
            <Link className="button" href={`/reddit/${running.id}`}>
              A scan is running: watch it
            </Link>
          ) : (
            <form action={startRedditScan} className="inline-form">
              {freshAvailable && (
                <button type="submit" name="kind" value="fresh" title="Recent posts, found by the research tool. They come with a date.">
                  Find new threads
                </button>
              )}
              <button type="submit" name="kind" value="ranking" className={freshAvailable ? "secondary" : undefined} title="Threads that Google shows for your searches.">
                Find ranking threads
              </button>
            </form>
          )}
        </section>
      )}

      {totals.threads > 0 && (
        <div className="stats">
          <Stat label="Strong" hint={`Score ${STRONG} or more, all scans`} value={<span className="ok">{totals.strong}</span>} />
          <Stat label="Fair" hint={`Score ${FAIR} to ${STRONG - 1}, all scans`} value={totals.fair} />
          <Stat label="Threads found" hint="Across every scan" value={totals.threads} />
        </div>
      )}

      {profile && (
        <section className="col">
          <div className="row">
            <h2>Best opportunities</h2>
            {latestDone && (
              <Link className="small" href={`/reddit/${latestDone.id}`}>
                See everything in the latest scan →
              </Link>
            )}
          </div>
          {best.length === 0 ? (
            <p className="card empty">
              {scans.length === 0
                ? "No scans yet. Start one above and the best threads will appear here."
                : "No thread has scored 40 or more yet. Open a scan to see the weaker matches, or adjust your keywords below."}
            </p>
          ) : (
            <div className="threads">
              {best.map((t) => (
                <ThreadCard key={t.id} thread={t} />
              ))}
            </div>
          )}
        </section>
      )}

      {scans.length > 0 && (
        <section className="card">
          <h2>Scans</h2>
          <table>
            <thead>
              <tr>
                <th>Scan</th>
                <th>Status</th>
                <th>Strong</th>
                <th>Fair</th>
                <th>Threads</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {scans.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link href={`/reddit/${s.id}`}>{s.kind === "fresh" ? "New threads" : "Ranking threads"}</Link>
                  </td>
                  <td>
                    <StatusPill status={s.status} />
                  </td>
                  <td>{s.strong || <span className="muted">0</span>}</td>
                  <td>{s.fair || <span className="muted">0</span>}</td>
                  <td>{s.threads_found}</td>
                  <td className="muted">{ago(s.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <details className="fold" open={editOpen}>
          <summary>
            What to look for{" "}
            {profile && (
              <span className="muted">
                · {profile.keywords.length} keywords, {profile.competitors.length} competitors, {profile.subreddits.length} subreddits · edit
              </span>
            )}
          </summary>
          <p className="muted small">
            The agent searches for these and rates every thread against the description. It never reads this from the
            web: only what you type here is used.
          </p>
          {error === "invalid-profile" && <p className="error">{ERRORS[error]}</p>}
          <form action={saveRedditProfile} className="stack">
            <label>
              Product name
              <input name="productName" required maxLength={100} defaultValue={profile?.productName} />
            </label>
            <label>
              What it does <span className="muted">(a few plain sentences: what it is, the problems it solves)</span>
              <textarea name="description" required minLength={20} maxLength={1000} rows={3} defaultValue={profile?.description} />
            </label>
            <label>
              Who it is for <span className="muted">(optional)</span>
              <input name="audience" maxLength={500} defaultValue={profile?.audience} />
            </label>
            <div className="grid">
              <label>
                Keywords <span className="muted">(one per line, up to 10)</span>
                <textarea name="keywords" rows={4} placeholder="shared inbox" defaultValue={profile?.keywords.join("\n")} />
              </label>
              <label>
                Competitors <span className="muted">(one per line, up to 10)</span>
                <textarea name="competitors" rows={4} defaultValue={profile?.competitors.join("\n")} />
              </label>
            </div>
            <label>
              Subreddits <span className="muted">(optional, one per line, up to 10)</span>
              <textarea name="subreddits" rows={2} placeholder="r/smallbusiness" defaultValue={profile?.subreddits.map((s) => `r/${s}`).join("\n")} />
            </label>
            <div className="inline-form">
              <button type="submit">Save</button>
            </div>
          </form>
          {searches.length > 0 && (
            <details>
              <summary className="muted small">The {searches.length} searches a scan runs</summary>
              <ul className="urls">
                {searches.map((s) => (
                  <li key={s.query}>{s.query}</li>
                ))}
              </ul>
            </details>
          )}
        </details>
      </section>
    </>
  );
}
