import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { stopRedditScan } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader, Stat, StatusPill } from "@/app/ui";
import { FAIR, STRONG, THREAD_COLUMNS, ThreadCard, tierOf, type ThreadRow, type Tier } from "../thread-card";

export const metadata = { title: "Reddit scan" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

const STOPPED: Record<string, string> = {
  budget_exceeded: "Rating stopped at this scan's budget.",
  model_unavailable:
    "Rating stopped because the AI model could not be reached. Run another scan to rate the rest; threads already rated are not asked about again.",
};

type Show = "best" | "weak" | "off" | "unrated" | "saved" | "replied" | "dismissed" | "all";
const isOpen = (t: ThreadRow) => t.status === "new" || t.status === "saved";
const inTiers = (tiers: Tier[]) => (t: ThreadRow) => isOpen(t) && tiers.includes(tierOf(t));
// The first four show threads still waiting for you; the next three, what you decided.
const SHOWS: { key: Show; label: string; match: (t: ThreadRow) => boolean }[] = [
  { key: "best", label: "Best", match: inTiers(["strong", "fair"]) },
  { key: "weak", label: "Weak matches", match: inTiers(["weak"]) },
  { key: "off", label: "Off topic", match: inTiers(["off"]) },
  { key: "unrated", label: "Not rated", match: inTiers(["unrated"]) },
  { key: "saved", label: "Saved", match: (t) => t.status === "saved" },
  { key: "replied", label: "Replied", match: (t) => t.status === "replied" },
  { key: "dismissed", label: "Dismissed", match: (t) => t.status === "dismissed" },
  { key: "all", label: "All", match: () => true },
];

export default async function RedditScanPage({
  params,
  searchParams,
}: {
  params: Promise<{ scanId: string }>;
  searchParams: Promise<{ show?: string; sort?: string; error?: string }>;
}) {
  const { scanId } = await params;
  if (!UUID.test(scanId)) notFound();
  const { orgId } = await requireSession();
  const query = await searchParams;
  const show = SHOWS.find((s) => s.key === query.show) ?? SHOWS[0];
  const newest = query.sort === "newest";

  const data = await getDeps().db.withOrg(orgId, async (tx) => {
    const [scan] = await tx.query<{
      status: string;
      kind: string;
      searches: { query: string }[];
      searches_failed: number;
      stopped_early: string | null;
      error: string | null;
      created_at: Date;
    }>(`select status, kind, searches, searches_failed, stopped_early, error, created_at from reddit_scans where id = $1`, [scanId]);
    if (!scan) return null;
    const threads = await tx.query<ThreadRow>(
      `select ${THREAD_COLUMNS}
         from reddit_threads t
        where exists (select 1 from reddit_findings f where f.scan_id = $1 and f.thread_id = t.id)
        order by t.is_opportunity desc nulls last, t.score desc nulls last, t.posted_at desc nulls last, t.title`,
      [scanId],
    );
    return { scan, threads };
  });
  if (!data) notFound();
  const { scan, threads } = data;

  const working = ["queued", "searching", "scoring"].includes(scan.status);
  const fresh = scan.kind === "fresh";
  const count = (tiers: Tier[]) => threads.filter((t) => tiers.includes(tierOf(t))).length;
  const rated = threads.length - count(["unrated"]);
  const shown = threads.filter(show.match);
  if (newest) shown.sort((a, b) => new Date(b.posted_at ?? 0).getTime() - new Date(a.posted_at ?? 0).getTime());
  const href = (next: { show?: string; sort?: string }) => {
    const p = new URLSearchParams();
    const s = next.show ?? show.key;
    const o = next.sort ?? (newest ? "newest" : "score");
    if (s !== "best") p.set("show", s);
    if (o !== "score") p.set("sort", o);
    return `/reddit/${scanId}${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "Reddit agent", href: "/reddit" }, { label: "Threads", href: "/reddit" }, { label: fresh ? "New threads" : "Ranking threads" }]}
        title={fresh ? "New threads from the past week" : "Threads ranking on Google"}
        status={<StatusPill status={scan.status} />}
        sub={`Started ${ago(scan.created_at)} · ${scan.searches.length} searches · ${fresh ? "found by the research tool" : "found on Google"}`}
      >
        {working && (
          <form action={stopRedditScan.bind(null, scanId)}>
            <button className="secondary">Stop scan</button>
          </form>
        )}
      </PageHeader>

      {query.error === "reply-link" && (
        <p className="card error">That link does not lead into this thread, so it was not saved. Paste the link to your own comment, or leave it empty.</p>
      )}
      {working && (
        <section className="card">
          <strong>
            {scan.status === "scoring"
              ? `Rating threads: ${rated} of ${threads.length}`
              : fresh
                ? "Asking the research tool for recent threads…"
                : "Searching Google… each search can take up to a minute."}
          </strong>
          <p className="muted small">This page updates on its own. Rated threads appear below as they come in.</p>
          <div className="progress">
            <span style={{ width: scan.status === "scoring" && threads.length ? `${Math.round((rated / threads.length) * 100)}%` : "6%" }} />
          </div>
        </section>
      )}
      {scan.status === "failed" && <p className="card error">This scan did not finish: {scan.error ?? "unknown error"}</p>}
      {scan.status === "stopped" && (
        <p className="card muted">
          You stopped this scan before it finished.{" "}
          {threads.length === 0
            ? "It had not found any threads yet."
            : `It had found ${threads.length} ${threads.length === 1 ? "thread" : "threads"} and rated ${rated}; those keep their scores.`}
        </p>
      )}

      {scan.status !== "failed" && threads.length > 0 && (
        <>
          <div className="stats">
            <Stat label="Strong" hint={`Score ${STRONG} or more: worth a reply`} value={<span className="ok">{count(["strong"])}</span>} />
            <Stat label="Fair" hint={`Score ${FAIR} to ${STRONG - 1}: worth a look`} value={count(["fair"])} />
            <Stat label="Threads found" hint={`${rated} rated by the AI`} value={threads.length} />
          </div>

          {scan.stopped_early && <p className="card warn">{STOPPED[scan.stopped_early] ?? `Rating stopped early: ${scan.stopped_early}.`}</p>}
          {scan.searches_failed > 0 && (
            <p className="card warn">
              {scan.searches_failed} of {scan.searches.length} searches could not be run, so some threads may be missing.
            </p>
          )}

          <div className="toolbar">
            <nav className="tabs" aria-label="Which threads to show">
              {SHOWS.map((s) => (
                <Link key={s.key} href={href({ show: s.key })} className={`tab${s.key === show.key ? " active" : ""}`} aria-current={s.key === show.key ? "page" : undefined}>
                  {s.label} <span className="count">{threads.filter(s.match).length}</span>
                </Link>
              ))}
            </nav>
            <nav className="tabs" aria-label="Order">
              <span className="muted small">Sort by</span>
              <Link href={href({ sort: "score" })} className={`tab${newest ? "" : " active"}`}>
                Score
              </Link>
              <Link href={href({ sort: "newest" })} className={`tab${newest ? " active" : ""}`}>
                Newest
              </Link>
            </nav>
          </div>

          {shown.length === 0 ? (
            <p className="card empty">
              {show.key === "best"
                ? working
                  ? "No strong or fair thread yet."
                  : "No open thread in this scan scored 40 or more. Look under “Weak matches”, or adjust your keywords."
                : "Nothing here."}
            </p>
          ) : (
            <div className="threads">
              {shown.map((t) => (
                <ThreadCard key={t.id} thread={t} back={href({})} />
              ))}
            </div>
          )}

          <p className="muted small">
            The AI rates each thread from its title{fresh ? "" : " and search snippet"} only, and fixed rules turn the
            ratings into the score. Titles and snippets are text from Reddit. Read a thread before you decide to
            reply. Nothing is posted from here.
          </p>
        </>
      )}

      {scan.status === "completed" && threads.length === 0 && (
        <p className="card empty">This scan found no Reddit threads. Try broader keywords.</p>
      )}
    </>
  );
}
