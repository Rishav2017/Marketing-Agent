import Link from "next/link";
import { citeTrend, loadOutcomeSignals, MOVED_PLACES } from "@/src/brain/outcomes";
import { getDeps } from "@/src/deps";
import { METRICS } from "@/src/outcomes/metrics";
import { outcomeSummary, type MetricSummary } from "@/src/outcomes/read";

const WINDOW_DAYS = 90;
const TYPE_LABELS: Record<string, string> = { article: "Article", ad_plan: "Ad plan", linkedin_post: "LinkedIn post", facebook_post: "Facebook post", x_post: "X post" };
const SEARCH_NOTES: Record<string, string> = {
  none: "Google is not connected, so search clicks and visits were not read.",
  partly: "Some sites could not be read from Google.",
  ok: "Search Console and Analytics were read too.",
};

/** One figure as a person reads it. A total for counts; first to latest for readings such as a rank. */
function figure(s: MetricSummary): string {
  const name = METRICS[s.metric].label + (s.dimension ? ` “${s.dimension}”` : "");
  if (s.metric === "published") return `Published ${s.from}`;
  if (s.kind === "point") {
    const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
    return s.first === s.latest ? `${name}: ${fmt(s.latest)}` : `${name}: ${fmt(s.first)} → ${fmt(s.latest)}${s.improved === null ? "" : s.improved ? " (better)" : " (worse)"}`;
  }
  if (s.unit === "minor" && s.currency) {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: s.currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return `${name}: ${new Intl.NumberFormat("en", { style: "currency", currency: s.currency }).format(s.total / 10 ** digits)}`;
  }
  return `${name}: ${s.total.toLocaleString("en-US")}`;
}

/** What published things did, per artifact, and what could not be tied to one. */
export async function OutcomesCard({ orgId, update, updated, search }: { orgId: string; update: () => Promise<void>; updated?: string; search?: string }) {
  const d = await getDeps().db.withOrg(orgId, async (tx) => {
    const [{ from, to }] = await tx.query<{ from: string; to: string }>(
      `select to_char(now() - make_interval(days => $1::int), 'YYYY-MM-DD') as "from", to_char(now() + interval '1 day', 'YYYY-MM-DD') as "to"`,
      [WINDOW_DAYS],
    );
    const summary = await outcomeSummary(tx, { from, to });
    const titles = await tx.query<{ id: string; topic: string }>(`select id, topic from runs where id = any($1::uuid[])`, [
      summary.artifacts.filter((a) => a.artifactType === "article").map((a) => a.artifactId),
    ]);
    // Read-only: an article that lost places. Nothing is proposed for it yet.
    const slips = (await loadOutcomeSignals(tx, new Date(`${to}T00:00:00Z`))).trends
      .filter((t) => -t.gained >= MOVED_PLACES)
      .sort((a, b) => a.gained - b.gained || a.keyword.localeCompare(b.keyword));
    return { ...summary, slips, titles: new Map(titles.map((t) => [t.id, t.topic])) };
  });
  const href = (type: string, id: string) => (type === "article" ? `/runs/${id}` : type === "ad_plan" ? `/ads?plan=${id}` : null);

  return (
    <section className="card" id="outcomes">
      <div className="card-head">
        <div>
          <h2>Outcomes</h2>
          <p className="muted small">What each published thing did in the last {WINDOW_DAYS} days. Counts are totals; ranks and positions show the first and latest reading, never a sum.</p>
        </div>
        <form action={update}>
          <button className="mini">Update outcomes</button>
        </form>
      </div>
      {updated !== undefined && /^\d+$/.test(updated) && (
        <p className="card ok-note">
          Updated: {updated} measurements on record. {SEARCH_NOTES[search ?? ""] ?? ""}
        </p>
      )}
      {d.slips.length > 0 && (
        <div className="card warn-note slips">
          <strong>{d.slips.length === 1 ? "One article lost places" : `${d.slips.length} articles lost places`}</strong>
          <ul>
            {d.slips.map((t) => (
              <li key={`${t.runId}-${t.keyword}`}>
                <Link href={`/runs/${t.runId}`}>{d.titles.get(t.runId) ?? "Article"}</Link> for “{t.keyword}”: position {citeTrend(t)}.
              </li>
            ))}
          </ul>
          <p className="muted small">For your attention only. Markie has no agent that refreshes an existing article yet, so nothing is suggested.</p>
        </div>
      )}
      {d.artifacts.length === 0 && d.unattributed.length === 0 ? (
        <p className="muted small">Nothing measured yet. Press “Update outcomes” after publishing, checking positions or reading ad results.</p>
      ) : (
        <ul className="outcomes">
          {d.artifacts.map((a) => {
            const to = href(a.artifactType, a.artifactId);
            const title = d.titles.get(a.artifactId) ?? TYPE_LABELS[a.artifactType] ?? a.artifactType;
            return (
              <li key={`${a.artifactType}-${a.artifactId}`}>
                <strong>
                  <span className="chip">{TYPE_LABELS[a.artifactType] ?? a.artifactType}</span> {to ? <Link href={to}>{title}</Link> : title}
                </strong>
                <span className="muted small">{a.summary.map(figure).join(" · ")}</span>
              </li>
            );
          })}
          {d.unattributed.map((u) => (
            <li key={u.key}>
              <strong>
                <span className="chip sub">{u.attribution === "ambiguous" ? `Could be ${u.candidates.length} articles` : "Not tied to anything Markie published"}</span>{" "}
                {u.key.replace(/^url:https:\/\//, "").replace(/^keyword:.*/, "a tracked keyword with no address")}
              </strong>
              <span className="muted small">{u.summary.map(figure).join(" · ")}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
