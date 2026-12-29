import { notFound } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import type { DimensionScore } from "@/src/reddit/scoring";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader, Stat, StatusPill } from "@/app/ui";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

const LABELS: Record<string, string> = {
  buyer_intent: "Buyer intent",
  product_relevance: "Product relevance",
  problem_alignment: "Problem fit",
  search_visibility: "Google visibility",
  audience_fit: "Audience fit",
  recency: "Recency",
};
const STOPPED: Record<string, string> = {
  budget_exceeded: "Rating stopped at this scan's budget.",
  model_unavailable: "Rating stopped because the AI model could not be reached. Run another scan to rate the rest; threads already rated are not asked about again.",
};

type Thread = {
  id: string;
  url: string;
  subreddit: string | null;
  title: string;
  snippet: string;
  google_position: number | null;
  posted_at: Date | null;
  rated: boolean;
  score: number | null;
  is_opportunity: boolean | null;
  intent_type: string | null;
  intent_level: string | null;
  reason: string | null;
  breakdown: DimensionScore[] | null;
};

export default async function RedditScanPage({ params }: { params: Promise<{ scanId: string }> }) {
  const { scanId } = await params;
  if (!UUID.test(scanId)) notFound();
  const { orgId } = await requireSession();

  const data = await getDeps().db.withOrg(orgId, async (tx) => {
    const [scan] = await tx.query<{
      status: string;
      kind: string;
      searches: { query: string }[];
      searches_failed: number;
      threads_found: number;
      threads_not_rated: number;
      stopped_early: string | null;
      error: string | null;
      created_at: Date;
    }>(
      `select status, kind, searches, searches_failed, threads_found, threads_not_rated, stopped_early, error, created_at
         from reddit_scans where id = $1`,
      [scanId],
    );
    if (!scan) return null;
    const threads = await tx.query<Thread>(
      `select t.id, t.url, t.subreddit, t.title, t.snippet, t.google_position, t.posted_at, (t.assessment is not null) as rated,
              t.score, t.is_opportunity, t.intent_type, t.intent_level, t.reason, t.breakdown
         from reddit_threads t
        where exists (select 1 from reddit_findings f where f.scan_id = $1 and f.thread_id = t.id)
        order by t.is_opportunity desc nulls last, t.score desc nulls last, t.title`,
      [scanId],
    );
    return { scan, threads };
  });
  if (!data) notFound();
  const { scan, threads } = data;

  const working = ["queued", "searching", "scoring"].includes(scan.status);
  const done = scan.status === "completed";
  const opportunities = threads.filter((t) => t.is_opportunity);
  const others = threads.filter((t) => t.rated && !t.is_opportunity);
  const rated = threads.filter((t) => t.rated).length;

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "Reddit agent", href: "/reddit" }, { label: "Threads", href: "/reddit" }, { label: "Scan" }]}
        title={scan.kind === "fresh" ? "New threads (past week)" : "Ranking threads"}
        status={<StatusPill status={scan.status} />}
        sub={`Started ${ago(scan.created_at)} · ${scan.searches.length} searches`}
      />

      {working && (
        <p className="card muted">
          {scan.status === "scoring"
            ? `Rating threads: ${rated} of ${threads.length} so far.`
            : scan.kind === "fresh"
              ? "Asking the research tool for recent threads."
              : "Searching Google. Each search can take up to a minute."}{" "}
          This page updates on its own.
        </p>
      )}
      {scan.status === "failed" && <p className="error">The scan failed: {scan.error ?? "unknown error"}</p>}

      {done && (
        <>
          <div className="stats">
            <Stat label="Opportunities" hint="Threads worth a reply" value={opportunities.length} />
            <Stat label="Threads found" hint="Reddit threads in the results" value={threads.length} />
            <Stat label="Not rated" hint="Over the limit, or the rating failed" value={scan.threads_not_rated} tone="wait" />
          </div>
          {scan.stopped_early && <p className="card warn">{STOPPED[scan.stopped_early] ?? `Rating stopped early: ${scan.stopped_early}.`}</p>}
          {scan.searches_failed > 0 && (
            <p className="card warn">
              {scan.searches_failed} of {scan.searches.length} searches could not be run, so some threads may be missing.
            </p>
          )}

          <section className="card">
            <h2>Opportunities</h2>
            <p className="muted small">
              Best first. The ratings come from an AI reading the title and search snippet only; the score is computed
              from them by fixed rules. Titles and snippets are text from Reddit. Open a thread and read it before you
              decide to reply. Nothing is posted from here.
            </p>
            {opportunities.length === 0 ? (
              <p className="muted">No thread in this scan was rated as an opportunity.</p>
            ) : (
              opportunities.map((t) => (
                <details key={t.id} className="issue">
                  <summary>
                    <strong>{t.score}</strong> · {t.title}
                    <span className="muted small">
                      {" "}
                      · {t.subreddit ? `r/${t.subreddit}` : "Reddit"} · {t.intent_level} intent
                      {t.google_position ? ` · Google position ${t.google_position}` : ""}
                      {t.posted_at ? ` · posted ${ago(t.posted_at)}` : ""}
                    </span>
                  </summary>
                  {t.snippet && <p className="small">{t.snippet}</p>}
                  <p className="small">
                    <strong>Why:</strong> {t.reason} <span className="muted">({t.intent_type?.replaceAll("_", " ")})</span>
                  </p>
                  <table>
                    <thead>
                      <tr>
                        <th>Dimension</th>
                        <th>Rating</th>
                        <th>Weight</th>
                        <th>Points</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(t.breakdown ?? []).map((b) => (
                        <tr key={b.dimension}>
                          <td>{LABELS[b.dimension] ?? b.dimension}</td>
                          <td>{b.rating ?? <span className="muted">unknown</span>}</td>
                          <td>{b.weight}</td>
                          <td>{b.contribution}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="small">
                    <a href={t.url} target="_blank" rel="noreferrer noopener">
                      Open on Reddit
                    </a>
                  </p>
                </details>
              ))
            )}
          </section>

          {others.length > 0 && (
            <section className="card">
              <h2>Not opportunities</h2>
              <ul className="urls">
                {others.map((t) => (
                  <li key={t.id}>
                    <a href={t.url} target="_blank" rel="noreferrer noopener">
                      {t.title}
                    </a>{" "}
                    <span className="muted">· {t.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
