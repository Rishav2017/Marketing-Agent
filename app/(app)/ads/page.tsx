import Link from "next/link";
import { removeAdGroup, removeAdKeyword, saveAdGroup, setAdPlanReview, startAdsPlan } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader } from "@/app/ui";
import { adLength, DESCRIPTION_MAX, DESCRIPTIONS, HEADLINE_MAX, HEADLINES, MATCH_LABELS, MATCH_TYPES } from "@/src/ads/limits";
import { estimateClicks, loadPlanWithGroups, plansToday, type PlanRow } from "@/src/ads/run";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { loadSource } from "@/src/social/run";

export const metadata = { title: "Ads" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERRORS: Record<string, string> = {
  "invalid-input": "That did not go through. The page must be a public https address, the offer needs a sentence, and the budget a number from 1 to 10,000.",
  "no-profile": "Tell Markie what you sell first: fill in “What to look for” on the Reddit page. The ads agent writes from it.",
  "daily-limit": "You have used today’s plans. More are available tomorrow.",
  "headline-long": `A headline is longer than ${HEADLINE_MAX} characters. Nothing was saved: shorten it and save again.`,
  "description-long": `A description is longer than ${DESCRIPTION_MAX} characters. Nothing was saved: shorten it and save again.`,
  "headline-count": `An ad needs ${HEADLINES.min} to ${HEADLINES.max} different headlines. Nothing was saved.`,
  "description-count": `An ad needs ${DESCRIPTIONS.min} to ${DESCRIPTIONS.max} different descriptions. Nothing was saved.`,
  last: "That is the last one, so it stays. A plan needs at least one ad group with one keyword.",
};
const DONE: Record<string, string> = {
  saved: "Saved. The plan is back in draft: approve it again when you are happy with it.",
  removed: "Removed. The plan is back in draft.",
  approved: "Approved. You can now download the file for Google Ads.",
  draft: "Back in draft.",
};
const STEP: Record<string, string> = { queued: "Starting…", researching: "Looking up what people search for and what a click costs…", writing: "Sorting keywords into ad groups and writing the ads…" };
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function AdsPage({ searchParams }: { searchParams: Promise<{ plan?: string; error?: string; done?: string }> }) {
  const { orgId } = await requireSession();
  const params = await searchParams;
  const { adsDailyPlans } = getDeps();

  const d = await getDeps().db.withOrg(orgId, async (tx) => {
    const plans = await tx.query<Pick<PlanRow, "id" | "status" | "review" | "page_url" | "campaign_name" | "error" | "created_at">>(
      `select id, status, review, page_url, campaign_name, error, created_at from ad_plans order by created_at desc limit 10`,
    );
    const wanted = params.plan && UUID.test(params.plan) ? params.plan : plans.find((p) => p.status === "completed")?.id;
    return { source: await loadSource(tx), used: await plansToday(tx), plans, open: wanted ? await loadPlanWithGroups(tx, wanted) : null };
  });

  const running = d.plans.find((p) => ["queued", "researching", "writing"].includes(p.status));
  const left = Math.max(0, adsDailyPlans - d.used);
  const open = d.open?.plan.status === "completed" ? d.open : null;
  const back = open ? `/ads?plan=${open.plan.id}` : "/ads";
  const estimate = open ? estimateClicks(Number(open.plan.daily_budget), open.groups) : null;
  const keywordCount = open?.groups.reduce((n, g) => n + g.keywords.length, 0) ?? 0;
  const flagged = open?.groups.filter((g) => g.checks.length > 0).length ?? 0;

  return (
    <>
      <AutoRefresh active={Boolean(running)} />
      <PageHeader
        crumbs={[{ label: "Ads" }]}
        title="Ads"
        sub="Google Search campaign plans: keywords, ad groups and ad text for one page. You review and approve, then import the plan into Google Ads yourself. Markie touches no ad account and spends nothing."
      />

      {params.error && ERRORS[params.error] && <p className="card warn">{ERRORS[params.error]}</p>}
      {!params.error && params.done && DONE[params.done] && <p className="card ok-note">{DONE[params.done]}</p>}

      {!d.source ? (
        <section className="card cta">
          <div>
            <h2>Start with your product profile</h2>
            <p className="muted small">The ads agent writes only from what you tell it about your product. The profile lives on the Reddit page for now.</p>
          </div>
          <Link className="button" href="/reddit">
            Fill in the profile
          </Link>
        </section>
      ) : (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>Plan a Search campaign</h2>
              <span className="muted small">
                Written for {d.source.product.name} · {left} of {adsDailyPlans} plans left today
              </span>
            </div>
          </div>
          <form action={startAdsPlan} className="li-form">
            <div className="ads-two">
              <label className="li-about">
                <span className="small muted">Page the ads send people to</span>
                <input name="pageUrl" required maxLength={500} placeholder="https://yoursite.com/pricing" />
              </label>
              <label className="li-about">
                <span className="small muted">What should a visitor do there?</span>
                <input name="conversion" required minLength={3} maxLength={200} placeholder="Start a free trial" />
              </label>
            </div>
            <label className="li-about">
              <span className="small muted">What does that page offer? Markie does not open the page, so say it here.</span>
              <textarea name="offer" required minLength={10} maxLength={600} rows={3} placeholder="What it is, who it is for, and anything true you want the ads to say (a price, a trial, a number)." />
            </label>
            <div className="li-row">
              <label className="li-field ads-budget">
                <span className="small muted">Daily budget, in your Google Ads currency</span>
                <input name="dailyBudget" type="number" required min={1} max={10000} step="0.01" defaultValue={25} />
              </label>
              <fieldset className="li-field">
                <legend className="small muted">Keyword match</legend>
                <div className="choice">
                  {MATCH_TYPES.map((m) => (
                    <label key={m}>
                      <input type="radio" name="matchType" value={m} defaultChecked={m === "phrase"} />
                      <span>{MATCH_LABELS[m]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <button disabled={Boolean(running) || left === 0}>{running ? "Planning…" : "Plan campaign"}</button>
            </div>
          </form>
        </section>
      )}

      {running && (
        <section className="card">
          <strong>Planning the campaign for {running.page_url}</strong>
          <p className="muted small">{STEP[running.status]} This takes about a minute. The page updates when it is ready.</p>
        </section>
      )}
      {d.plans[0]?.status === "failed" && (
        <p className="card warn">
          The last plan {ago(d.plans[0].created_at)} did not finish: {d.plans[0].error ?? "something went wrong"}
        </p>
      )}

      {open && (
        <>
          <section className="card">
            <div className="card-head">
              <div>
                <h2>{open.plan.campaign_name}</h2>
                <span className="muted small">
                  For <a href={open.plan.page_url} target="_blank" rel="noopener noreferrer">{open.plan.page_url}</a> · made {ago(open.plan.created_at)} ·{" "}
                  {open.plan.review === "approved" ? `approved by ${open.plan.decided_by ?? "you"}` : "draft, not approved"}
                </span>
              </div>
              <div className="row">
                {open.plan.review === "approved" ? (
                  <>
                    <a className="button" href={`/ads/export?plan=${open.plan.id}`}>
                      Download for Google Ads
                    </a>
                    <form action={setAdPlanReview.bind(null, open.plan.id, "draft")}>
                      <button className="mini quiet">Back to draft</button>
                    </form>
                  </>
                ) : (
                  <form action={setAdPlanReview.bind(null, open.plan.id, "approved")}>
                    <button>Approve plan</button>
                  </form>
                )}
              </div>
            </div>
            <div className="dash-facts ads-facts">
              <div>
                <strong>{money(Number(open.plan.daily_budget))}</strong>
                <span className="muted small">a day, the budget you set</span>
              </div>
              <div>
                <strong>{open.groups.length}</strong>
                <span className="muted small">ad groups, {keywordCount} keywords ({MATCH_LABELS[open.plan.match_type].toLowerCase()} match)</span>
              </div>
              <div>
                <strong>{estimate ? `$${money(estimate.avgCpc)}` : "n/a"}</strong>
                <span className="muted small">average price of a click (USD, an estimate)</span>
              </div>
              <div>
                <strong>{estimate ? (estimate.clicks < 1 ? "less than 1" : `about ${estimate.clicks}`) : "n/a"}</strong>
                <span className="muted small">clicks a day at that price, if the budget is in USD</span>
              </div>
            </div>
            {estimate && estimate.clicks < 1 && (
              <p className="post-alert">
                At these prices the daily budget buys less than one click a day. Raise the budget, or remove the most expensive keywords below.
              </p>
            )}
            {flagged > 0 && (
              <p className="post-alert">
                {flagged} ad {flagged === 1 ? "group has" : "groups have"} something to check before you approve. It is marked below.
              </p>
            )}
            {open.plan.negatives.length > 0 && (
              <p className="small muted ads-negatives">
                Searches containing these words will not show your ads:{" "}
                {open.plan.negatives.map((n) => (
                  <span key={n} className="chip">
                    {n}
                  </span>
                ))}
              </p>
            )}
          </section>

          {open.groups.map((g) => (
            <section key={g.id} className="card ads-group">
              <div className="card-head">
                <div>
                  <h2>{g.name}</h2>
                  <span className="muted small">
                    Ad group {g.position} · {g.keywords.length} keywords · {g.headlines.length} headlines · {g.descriptions.length} descriptions
                    {g.edited && " · edited by you"}
                  </span>
                </div>
                <form action={removeAdGroup.bind(null, g.id, back)}>
                  <button className="mini quiet" disabled={open.groups.length === 1}>
                    Remove group
                  </button>
                </form>
              </div>
              {g.checks.length > 0 && (
                <ul className="post-checks">
                  {g.checks.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              )}

              <div className="ads-cols">
                <div>
                  <h3>Keywords</h3>
                  <table className="ads-table">
                    <thead>
                      <tr>
                        <th>Keyword</th>
                        <th className="num">Searches a month</th>
                        <th className="num">Click price</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {g.keywords.map((k) => (
                        <tr key={k.keyword}>
                          <td>{k.keyword}</td>
                          <td className="num">{k.volume.toLocaleString("en-US")}</td>
                          <td className="num">{typeof k.cpc === "number" ? `$${money(k.cpc)}` : "n/a"}</td>
                          <td className="num">
                            <form action={removeAdKeyword.bind(null, g.id, k.keyword, back)}>
                              <button className="linkish" disabled={g.keywords.length === 1} aria-label={`Remove ${k.keyword}`}>
                                Remove
                              </button>
                            </form>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div>
                  <h3>The ad</h3>
                  <p className="small muted">Google shows up to three headlines and two descriptions at a time, in combinations it tests.</p>
                  <ul className="ads-lines">
                    {g.headlines.map((h) => (
                      <li key={h}>
                        <span>{h}</span>
                        <span className="muted small">
                          {adLength(h)}/{HEADLINE_MAX}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <ul className="ads-lines desc">
                    {g.descriptions.map((t) => (
                      <li key={t}>
                        <span>{t}</span>
                        <span className="muted small">
                          {adLength(t)}/{DESCRIPTION_MAX}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <details className="replied">
                    <summary className="mini">Edit ad text</summary>
                    <form action={saveAdGroup.bind(null, g.id, back)} className="replied-form ads-edit">
                      <label>
                        Headlines, one a line ({HEADLINES.min} to {HEADLINES.max}, at most {HEADLINE_MAX} characters each)
                        <textarea name="headlines" rows={Math.max(6, g.headlines.length + 1)} defaultValue={g.headlines.join("\n")} />
                      </label>
                      <label>
                        Descriptions, one a line ({DESCRIPTIONS.min} to {DESCRIPTIONS.max}, at most {DESCRIPTION_MAX} characters each)
                        <textarea name="descriptions" rows={5} defaultValue={g.descriptions.join("\n")} />
                      </label>
                      <button className="mini">Save ad text</button>
                    </form>
                  </details>
                </div>
              </div>
            </section>
          ))}

          <section className="card">
            <h2>Getting it into Google Ads</h2>
            <ol className="ads-steps small">
              <li>Approve the plan, then download the file.</li>
              <li>Open Google Ads Editor (Google’s free desktop app) and choose Account, Import, From file.</li>
              <li>Check what it is about to add, then post the changes to your account.</li>
              <li>Everything arrives paused. Nothing is spent until you switch the campaign on in Google Ads.</li>
            </ol>
            <p className="small muted">The file has not been tried in Google Ads Editor yet. If the import complains about a column, the plan above has everything to enter by hand.</p>
          </section>
        </>
      )}

      {d.plans.length > 0 && (
        <section className="card">
          <h2>Recent plans</h2>
          <ul className="lib">
            {d.plans.map((p) => (
              <li key={p.id}>
                {p.status === "completed" ? <Link href={`/ads?plan=${p.id}`}>{p.page_url}</Link> : <span>{p.page_url}</span>}
                <div className="lib-meta">
                  <span className="chip">{p.status === "completed" ? (p.review === "approved" ? "Approved" : "Draft") : p.status === "failed" ? "Did not finish" : "In progress"}</span>
                  <span className="muted small">{ago(p.created_at)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
