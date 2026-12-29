import Link from "next/link";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { env } from "@/src/env";
import { loadProfile } from "@/src/reddit/profile";
import { FRESH_UNAVAILABLE, MAX_SCORED } from "@/src/reddit/run";
import { buildSearches } from "@/src/reddit/searches";
import { saveRedditProfile, startRedditScan } from "@/app/actions";
import { ago, PageHeader, StatusPill } from "@/app/ui";

export const dynamic = "force-dynamic";

type Scan = { id: string; kind: string; status: string; threads_found: number; opportunities: number; created_at: Date };

const ERRORS: Record<string, string> = {
  "invalid-profile":
    "Check the profile: a product name, a description of at least 20 characters, and at least one keyword or competitor. Up to 10 of each, and subreddits written like r/smallbusiness.",
  "no-profile": "Save the profile first, so there is something to search for.",
  "invalid-input": "That scan could not be started.",
  "fresh-unavailable": FRESH_UNAVAILABLE,
  "daily-limit": "Your organisation has used its new-thread searches for today. Try again tomorrow; ranking scans still work.",
};

export default async function RedditPage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const { orgId } = await requireSession();
  const { error, saved } = await searchParams;
  const { profile, scans } = await getDeps().db.withOrg(orgId, async (tx) => ({
    profile: await loadProfile(tx),
    scans: await tx.query<Scan>(
      `select s.id, s.kind, s.status, s.threads_found, s.created_at,
              (select count(distinct t.id)::int from reddit_findings f join reddit_threads t on t.id = f.thread_id
                where f.scan_id = s.id and t.is_opportunity) as opportunities
         from reddit_scans s order by s.created_at desc limit 50`,
    ),
  }));
  const searches = profile ? buildSearches(profile) : [];
  const sample = env().MARKIE_RESEARCH_PROVIDER === "stub";
  const freshAvailable = await getDeps().threadResearch.available();

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Reddit agent", href: "/reddit" }, { label: "Threads" }]}
        title="Reddit threads"
        sub="Finds Reddit threads on Google where people ask about what you sell, and scores each one. Nothing is posted."
      />

      <section className="card">
        <h2>What to look for</h2>
        <p className="muted small">
          The agent searches Google for these and rates every thread against the description. It never reads this from
          the web: only what you type here is used.
        </p>
        {error && <p className="error">{ERRORS[error] ?? "Something went wrong."}</p>}
        {saved && !error && <p className="ok">Saved.</p>}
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
          <label>
            Keywords <span className="muted">(one per line, up to 10)</span>
            <textarea name="keywords" rows={3} placeholder="shared inbox" defaultValue={profile?.keywords.join("\n")} />
          </label>
          <label>
            Competitors <span className="muted">(one per line, up to 10)</span>
            <textarea name="competitors" rows={2} defaultValue={profile?.competitors.join("\n")} />
          </label>
          <label>
            Subreddits <span className="muted">(optional, one per line, up to 10)</span>
            <textarea name="subreddits" rows={2} placeholder="r/smallbusiness" defaultValue={profile?.subreddits.map((s) => `r/${s}`).join("\n")} />
          </label>
          <div className="inline-form">
            <button type="submit">Save</button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2>Find threads</h2>
        {searches.length === 0 ? (
          <p className="muted">Save the profile above to start.</p>
        ) : (
          <>
            <p className="muted small">
              Runs {searches.length} Google {searches.length === 1 ? "search" : "searches"} and rates up to {MAX_SCORED}{" "}
              threads. It takes a few minutes.{sample && " This server is set to sample data, so the threads will be made-up examples."}
            </p>
            <details>
              <summary className="muted small">The searches</summary>
              <ul className="urls">
                {searches.map((s) => (
                  <li key={s.query}>{s.query}</li>
                ))}
              </ul>
            </details>
            <form action={startRedditScan} className="inline-form">
              <button type="submit" name="kind" value="ranking">
                Find ranking threads
              </button>
              {freshAvailable && (
                <button type="submit" name="kind" value="fresh" className="secondary">
                  Find new threads (past week)
                </button>
              )}
            </form>
            <p className="muted small">
              Ranking threads are the ones Google shows for your searches. New threads are recent posts found by the
              research tool; they come with a date and no Google position.
              {!freshAvailable && " New-thread scans are not available on this server at the moment."}
            </p>
          </>
        )}
      </section>

      <section className="card">
        <h2>Scans</h2>
        {scans.length === 0 ? (
          <p className="muted">No scans yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Kind</th>
                <th>Status</th>
                <th>Threads</th>
                <th>Opportunities</th>
              </tr>
            </thead>
            <tbody>
              {scans.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link href={`/reddit/${s.id}`}>{ago(s.created_at)}</Link>
                  </td>
                  <td>{s.kind === "fresh" ? "New threads" : "Ranking"}</td>
                  <td>
                    <StatusPill status={s.status} />
                  </td>
                  <td>{s.threads_found}</td>
                  <td>{s.status === "completed" ? s.opportunities : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
