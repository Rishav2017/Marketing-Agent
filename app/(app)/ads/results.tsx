import { REFRESH_MINUTES, resultNotes, WINDOW_DAYS, type Part, type StoredResults } from "@/src/ads/results";
import type { PlanRow } from "@/src/ads/run";

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number) => n.toLocaleString("en-US");
const rate = (clicks: number, shown: number) => (shown > 0 ? `${((clicks / shown) * 100).toFixed(1)}%` : "n/a");
const each = (spend: number, clicks: number) => (clicks > 0 ? money(spend / clicks) : "n/a");
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const STATE: Record<NonNullable<PlanRow["results_state"]>, string> = {
  paused: "Not switched on. It is paused, so it is not shown and spends nothing.",
  running: "Switched on.",
  review: "Being processed by the ad platform.",
  issues: "The ad platform reports a problem with it. Open it there to see what.",
  removed: "No longer in the ad account. It was removed there, so there is nothing more to read.",
};
const KIND: Record<Part["kind"], string> = { group: "Ad groups", keyword: "Keywords", ad: "Ad variations" };

/**
 * How a sent plan's campaign is doing: read from the ad platform on request and shown from what
 * was stored. Markie only reads here; nothing on this panel changes the campaign.
 */
export function AdResults(props: { plan: PlanRow; results: StoredResults; platform: string; clicksLabel: string; currency: string; canRefresh: boolean; refresh: () => Promise<void>; when: (d: Date) => string }) {
  const { plan, results, platform, currency } = props;
  const practice = plan.sent_via === "practice";
  const total = results.days.reduce((t, d) => ({ impressions: t.impressions + d.impressions, clicks: t.clicks + d.clicks, spend: t.spend + d.spend }), { impressions: 0, clicks: 0, spend: 0 });
  const notes = plan.results_at ? resultNotes({ state: plan.results_state, days: results.days, parts: results.parts }) : [];
  const active = results.days.filter((d) => d.impressions > 0 || d.spend > 0);

  return (
    <div className="ads-send ads-results">
      <div className="row">
        <strong>Results, last {WINDOW_DAYS} days</strong>
        {practice && <span className="chip medium">Made-up practice numbers</span>}
        {props.canRefresh && (
          <form action={props.refresh}>
            <button className="mini">{plan.results_at ? "Refresh" : practice ? "Show practice results" : `Read from ${platform}`}</button>
          </form>
        )}
      </div>
      {plan.results_error && (
        <p className="post-alert">
          The last read did not work: {plan.results_error}
          {plan.results_at ? ` These are the numbers from ${props.when(plan.results_at)}.` : ""}
        </p>
      )}
      {!plan.results_at ? (
        <p className="small muted">
          {practice
            ? "Nothing is in any ad account, so there are no real results. You can show made-up numbers to see how this panel looks."
            : `Nothing read yet. Markie only reads from ${platform} here and changes nothing. Until you switch the campaign on there, there is nothing to count.`}
        </p>
      ) : (
        <>
          <p className="small muted">
            {practice ? "These numbers are invented for trying the screen. They came from no ad account." : `${STATE[plan.results_state ?? "paused"]}${plan.results_detail ? ` ${platform} says: ${plan.results_detail}.` : ""}`} Read{" "}
            {props.when(plan.results_at)}; at most one read every {REFRESH_MINUTES} minutes.
          </p>
          {plan.results_state !== "removed" && (
            <div className="dash-facts ads-facts">
              <div>
                <strong>{money(total.spend)}</strong>
                <span className="muted small">spent{currency ? `, ${currency}` : ""}</span>
              </div>
              <div>
                <strong>{count(total.impressions)}</strong>
                <span className="muted small">times shown</span>
              </div>
              <div>
                <strong>{count(total.clicks)}</strong>
                <span className="muted small">
                  {props.clicksLabel} · {rate(total.clicks, total.impressions)} of times shown
                </span>
              </div>
              <div>
                <strong>{each(total.spend, total.clicks)}</strong>
                <span className="muted small">a click, on average</span>
              </div>
            </div>
          )}
          {notes.length > 0 && (
            <ul className="ads-notes small">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {(["group", "ad", "keyword"] as const).map((kind) => {
            const parts = results.parts.filter((p) => p.kind === kind);
            if (parts.length === 0) return null;
            return (
              <details key={kind} open={kind !== "keyword"}>
                <summary className="small">
                  {KIND[kind]} ({parts.length})
                </summary>
                <table className="ads-table">
                  <thead>
                    <tr>
                      <th>{KIND[kind]}</th>
                      <th className="num">Spent</th>
                      <th className="num">Shown</th>
                      <th className="num">Clicks</th>
                      <th className="num">Click rate</th>
                      <th className="num">A click</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parts.slice(0, 50).map((p) => (
                      <tr key={p.ref}>
                        <td>{p.label}</td>
                        <td className="num">{money(p.spend)}</td>
                        <td className="num">{count(p.impressions)}</td>
                        <td className="num">{count(p.clicks)}</td>
                        <td className="num">{rate(p.clicks, p.impressions)}</td>
                        <td className="num">{each(p.spend, p.clicks)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            );
          })}
          {active.length > 0 && (
            <details>
              <summary className="small">Day by day ({active.length} days with activity)</summary>
              <table className="ads-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th className="num">Spent</th>
                    <th className="num">Shown</th>
                    <th className="num">Clicks</th>
                    <th className="num">Click rate</th>
                  </tr>
                </thead>
                <tbody>
                  {[...active].reverse().map((d) => (
                    <tr key={d.day}>
                      <td>{day(d.day)}</td>
                      <td className="num">{money(d.spend)}</td>
                      <td className="num">{count(d.impressions)}</td>
                      <td className="num">{count(d.clicks)}</td>
                      <td className="num">{rate(d.clicks, d.impressions)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          {!practice && <p className="small muted">Days are counted in the ad account’s time zone, and the ad platform can still adjust recent days. Sign-ups and sales are not counted: that needs tracking on your site.</p>}
        </>
      )}
    </div>
  );
}
