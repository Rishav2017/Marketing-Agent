import Link from "next/link";
import { checkAdPlan, chooseGoogleAdsAccount, disconnectGoogleAds, refreshAdResults, removeAdGroup, removeAdKeyword, saveAdGroup, sendAdPlan, setAdPlanReview, settleAdPlan, startAdsPlan } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { AdSteps, AdsTabs, PlanStatus } from "./tabs";
import { ago, PageHeader } from "@/app/ui";
import { COUNTRIES, isCountry } from "@/src/ads/google/campaign";
import { getConnection, showAccountId } from "@/src/ads/google/connect";
import { googleAdsSettings } from "@/src/ads/google/oauth";
import { adLength, DESCRIPTION_MAX, DESCRIPTIONS, HEADLINE_MAX, HEADLINES, MATCH_LABELS, MATCH_TYPES } from "@/src/ads/limits";
import { loadResults } from "@/src/ads/results";
import { estimateClicks, loadPlanWithGroups, plansToday, type PlanRow } from "@/src/ads/run";
import { AdResults } from "./results";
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
  "not-configured": "Sending to Google Ads is not set up on this server yet. The file download still works.",
  "connect-denied": "Google Ads was not connected: the sign-in was cancelled.",
  "connect-state": "Google Ads was not connected: the sign-in did not come back to the browser it started in. Try again.",
  "connect-failed": "Google Ads was not connected: Google did not complete the sign-in. Try again.",
  "connect-no-accounts": "That Google sign-in has no active Google Ads account to use. Sign in with the Google account that manages your ads.",
  "connect-test-only": "Google has not yet allowed this app to use real Google Ads accounts, only test accounts. Sign in with a test account, or ask whoever runs this server to apply for access.",
  "results-soon": "These results were read a few minutes ago. They can be read again 15 minutes after the last read.",
  "results-account": "This campaign was created in a different ad account from the one connected now. Connect that account to read its results.",
  "results-refused": "The ad platform refused the read. Its reason is shown on the plan. The last numbers are kept.",
  "results-no-answer": "The ad platform did not answer. Nothing changed; try again in a minute.",
  "send-not-connected": "Connect Google Ads first.",
  "send-expired": "Google no longer accepts the saved sign-in. Connect Google Ads again. Nothing was created.",
  "send-not-ready": "This plan is not ready to send: it has to be approved, then checked with Google Ads, with no changes in between.",
  "send-cap": "You have sent today’s campaigns to Google Ads. More are available tomorrow.",
  "check-refused": "Google Ads found a problem with this plan. Nothing was created. Its reason is shown on the plan.",
  "send-refused": "Google Ads refused the campaign. Nothing was created. Its reason is shown on the plan.",
  "send-unconfirmed": "Google Ads gave no clear answer, so the campaign may or may not exist. Look in Google Ads, then say which it was on the plan.",
};
const DONE: Record<string, string> = {
  saved: "Saved. The plan is back in draft: approve it again when you are happy with it.",
  removed: "Removed. The plan is back in draft.",
  approved: "Approved. You can now download the file for Google Ads.",
  draft: "Back in draft.",
  connected: "Google Ads is connected.",
  "choose-account": "Signed in. Choose the Google Ads account to use.",
  disconnected: "Google Ads is disconnected. Campaigns already created stay in Google Ads.",
  checked: "Google Ads checked the plan and found no problems. Nothing has been created yet.",
  results: "Results read.",
  sent: "The campaign is created, paused. It spends nothing until you switch it on in Google Ads.",
  settled: "Noted.",
};
const PRACTICE_DONE: Record<string, string> = {
  connected: "A practice account is connected. Nothing here reaches Google Ads.",
  checked: "Practice check passed. Google was not asked, and nothing has been created.",
  sent: "Practice send recorded. Nothing was created in Google Ads.",
};
const STEP: Record<string, string> = { queued: "Starting…", researching: "Looking up what people search for and what a click costs…", writing: "Sorting keywords into ad groups and writing the ads…" };
/** The site an ad points at, as a search result would show it. */
const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function AdsPage({ searchParams }: { searchParams: Promise<{ plan?: string; error?: string; done?: string }> }) {
  const { orgId } = await requireSession();
  const params = await searchParams;
  const { adsDailyPlans } = getDeps();

  const d = await getDeps().db.withOrg(orgId, async (tx) => {
    const plans = await tx.query<Pick<PlanRow, "id" | "status" | "review" | "page_url" | "campaign_name" | "error" | "created_at">>(
      `select id, status, review, page_url, campaign_name, error, created_at from ad_plans where network = 'google' order by created_at desc limit 10`,
    );
    const wanted = params.plan && UUID.test(params.plan) ? params.plan : plans.find((p) => p.status === "completed")?.id;
    return { source: await loadSource(tx), used: await plansToday(tx), plans, open: wanted ? await loadPlanWithGroups(tx, wanted) : null, conn: await getConnection(tx), results: wanted ? await loadResults(tx, wanted) : null };
  });

  const running = d.plans.find((p) => ["queued", "researching", "writing"].includes(p.status));
  const left = Math.max(0, adsDailyPlans - d.used);
  const open = d.open?.plan.status === "completed" ? d.open : null;
  const back = open ? `/ads?plan=${open.plan.id}` : "/ads";
  const estimate = open ? estimateClicks(Number(open.plan.daily_budget), open.groups) : null;
  const keywordCount = open?.groups.reduce((n, g) => n + g.keywords.length, 0) ?? 0;
  const done = { ...DONE, ...(d.conn?.state === "connected" && d.conn.practice ? PRACTICE_DONE : {}) };
  const flagged = open?.groups.filter((g) => g.checks.length > 0).length ?? 0;
  const google = googleAdsSettings();
  // A practice connection counts only in practice mode, and a real one only outside it.
  const conn = d.conn?.state === "connected" && google && d.conn.practice === google.practice ? d.conn : null;
  const plan = open?.plan;
  const checked = Boolean(plan && conn && plan.checked_at && plan.decided_at && plan.checked_at >= plan.decided_at && plan.checked_customer === conn.accountId);
  const country = plan && isCountry(plan.country) ? plan.country : "US";

  return (
    <>
      <AutoRefresh active={Boolean(running)} />
      <PageHeader
        crumbs={[{ label: "Ads" }]}
        title="Ads"
        sub="Google Search campaign plans: keywords, ad groups and ad text for one page. You review and approve, then create the plan in your Google Ads account as a paused campaign, or download it. Markie never switches a campaign on and spends nothing."
      />

      <AdsTabs active="search" />

      {params.error && ERRORS[params.error] && <p className="card warn">{ERRORS[params.error]}</p>}
      {!params.error && params.done && done[params.done] && <p className="card ok-note">{done[params.done]}</p>}

      <div className="ads-layout">
        <div className="ads-main">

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
        <details className="card ads-new" open={!open}>
          <summary className="card-head">
            <div>
              <h2>Plan a Search campaign</h2>
              <span className="muted small">
                Written for {d.source.product.name} · {left} of {adsDailyPlans} plans left today
              </span>
            </div>
            <span className="ads-new-toggle" aria-hidden="true" />
          </summary>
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
        </details>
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
                <h2 className="ads-title">
                  {open.plan.campaign_name} <PlanStatus review={open.plan.review} sendStatus={open.plan.send_status} />
                </h2>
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
            <AdSteps approved={open.plan.review === "approved"} checked={checked} sendStatus={open.plan.send_status} platform="Google Ads" />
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

            {plan && plan.send_status === "sent" && (
              <div className="ads-send done">
                <strong>{plan.sent_via === "practice" ? "Practice send: nothing is in Google Ads" : "Created in Google Ads, paused"}</strong>
                <p className="small muted">
                  {plan.sent_at ? ago(plan.sent_at) : ""} by {plan.sent_by ?? "you"}
                  {plan.sent_via === "api" && plan.remote_account_name ? ` in ${plan.remote_account_name} (${showAccountId(plan.remote_customer ?? "")})` : ""}
                  {plan.remote_campaign ? ` · campaign id ${plan.remote_campaign.split("/").pop()}` : ""}.{" "}
                  {plan.sent_via === "api" && "It spends nothing until you switch it on in Google Ads. Changes made here do not change it there."}
                </p>
                {plan.sent_via === "api" && (
                  <a className="button" href="https://ads.google.com/" target="_blank" rel="noopener noreferrer">
                    Open Google Ads
                  </a>
                )}
              </div>
            )}
            {plan && plan.send_status === "sent" && d.results && (
              <AdResults
                plan={plan}
                results={d.results}
                platform="Google Ads"
                clicksLabel="clicks"
                currency={plan.sent_via === "api" ? (conn?.currency ?? "") : ""}
                canRefresh={Boolean(conn && !conn.invalid)}
                refresh={refreshAdResults.bind(null, plan.id)}
                when={ago}
              />
            )}
            {plan && plan.send_status === "sending" && <p className="ads-send small muted">Sending to Google Ads…</p>}
            {plan && plan.send_status === "unconfirmed" && (
              <div className="ads-send">
                <p className="post-alert">
                  Google Ads gave no clear answer{plan.send_error ? ` (${plan.send_error})` : ""}. The campaign “{plan.campaign_name}” may or may not exist
                  {plan.remote_account_name ? ` in ${plan.remote_account_name}` : ""}. Markie will not send it again. Look in Google Ads, then say which it was.
                </p>
                <div className="row start">
                  <form action={settleAdPlan.bind(null, plan.id, "sent")}>
                    <button className="mini">It is in Google Ads</button>
                  </form>
                  <form action={settleAdPlan.bind(null, plan.id, "not-sent")}>
                    <button className="mini">It is not there</button>
                  </form>
                </div>
              </div>
            )}
            {plan && plan.review === "approved" && !plan.send_status && google && (
              <div className="ads-send">
                <strong>Create it in Google Ads</strong>
                {(plan.send_error || plan.check_error) && <p className="post-alert">Google Ads said: {plan.send_error ?? plan.check_error}</p>}
                {!conn || conn.invalid ? (
                  <p className="small muted">Connect a Google Ads account above to create this plan there as a paused campaign.</p>
                ) : checked ? (
                  <>
                    <p className="small muted">
                      {conn.practice ? "Practice check passed (Google was not asked). This is what would be created:" : "Google Ads checked this plan and found no problems. This is what will be created:"}
                    </p>
                    <dl className="ads-confirm">
                      <dt>Account</dt>
                      <dd>
                        {conn.practice ? `${conn.accountName}: nothing is sent to Google` : `${conn.accountName} (${showAccountId(conn.accountId)})`}
                      </dd>
                      <dt>Campaign</dt>
                      <dd>{plan.campaign_name}, Google Search only</dd>
                      <dt>Daily budget</dt>
                      <dd>
                        {money(Number(plan.daily_budget))} {conn.currency}
                      </dd>
                      <dt>Shown in</dt>
                      <dd>{COUNTRIES[country].name}</dd>
                      <dt>Bidding</dt>
                      <dd>Maximize clicks{plan.max_cpc ? `, at most ${money(Number(plan.max_cpc))} ${conn.currency} a click` : ", no limit on the price of a click"}</dd>
                      <dt>Contents</dt>
                      <dd>
                        {open!.groups.length} ad groups, {keywordCount} keywords, {open!.groups.length} ads, {plan.negatives.length} excluded words
                      </dd>
                      <dt>Declaration</dt>
                      <dd>Sent to Google as containing no EU political advertising</dd>
                      <dt>Status</dt>
                      <dd>Everything is created paused. You switch it on in Google Ads.</dd>
                    </dl>
                    <div className="row start">
                      <form action={sendAdPlan.bind(null, plan.id)}>
                        <button>{conn.practice ? "Create paused campaign (practice)" : "Create paused campaign"}</button>
                      </form>
                    </div>
                  </>
                ) : (
                  <p className="small muted">
                    {conn.practice ? "Practice mode: the check and the send are simulated. Nothing reaches Google." : "First Google Ads checks the whole plan without creating anything. You confirm on the next step."}
                  </p>
                )}
                {conn && !conn.invalid && (
                  <details className="replied" open={!checked}>
                    <summary className="mini">{checked ? "Change these settings" : "Campaign settings"}</summary>
                    <form action={checkAdPlan.bind(null, plan.id)} className="li-row ads-check">
                      <label className="li-field">
                        <span className="small muted">Show the ads in</span>
                        <select name="country" defaultValue={country}>
                          {Object.entries(COUNTRIES).map(([code, c]) => (
                            <option key={code} value={code}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="li-field">
                        <span className="small muted">Most to pay for one click{conn.currency ? `, in ${conn.currency}` : ""} (optional)</span>
                        <input name="maxCpc" type="number" min={0.01} max={1000} step="0.01" defaultValue={plan.max_cpc ?? ""} placeholder="No limit" />
                      </label>
                      <button className="mini">{conn.practice ? "Check (practice)" : "Check with Google Ads"}</button>
                    </form>
                    <p className="small muted">The searches and click prices above are for the United States, whichever country you choose.</p>
                  </details>
                )}
              </div>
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
                  <h2 className="ads-title">
                    <span className="ads-num" aria-hidden="true">
                      {g.position}
                    </span>
                    {g.name}
                  </h2>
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
                  <div className="ads-scroll">
<table className="ads-table ads-keywords">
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
                          <td className="num">{typeof k.cpc === "number" ? `$${money(k.cpc)}` : <span className="muted">n/a</span>}</td>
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
                </div>
                <div>
                  <h3>The ad</h3>
                  <div className="serp-preview" aria-label="One way this ad could look in Google Search">
                    <div className="serp-preview-site">
                      <strong>Sponsored</strong>
                      <span className="muted small">{siteOf(open.plan.page_url)}</span>
                    </div>
                    <div className="serp-preview-title">{g.headlines.slice(0, 3).join(" | ")}</div>
                    <p className="small">{g.descriptions.slice(0, 2).join(" ")}</p>
                  </div>
                  <p className="small muted">A sketch of one combination. Google shows up to three headlines and two descriptions at a time, in combinations it tests.</p>
                  <h4 className="ads-sub">Headlines</h4>
                  <ul className="ads-lines heads">
                    {g.headlines.map((h) => (
                      <li key={h}>
                        <span>{h}</span>
                        <span className="muted small">
                          {adLength(h)}/{HEADLINE_MAX}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <h4 className="ads-sub">Descriptions</h4>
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
            <h2>Or import the file yourself</h2>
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

        </div>
        <aside className="ads-rail">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              <span className={`ads-dot${conn && !conn.invalid ? " on" : ""}`} aria-hidden="true" />
              Google Ads account
            </h2>
            <span className="muted small">
              {!google
                ? "Not set up on this server yet. You can still download a plan and import it yourself."
                : d.conn?.state === "choosing"
                  ? "Signed in. Choose the account campaigns should be created in."
                  : conn
                    ? `${conn.accountName}${conn.practice ? "" : ` · ${showAccountId(conn.accountId)}`}${conn.currency ? ` · ${conn.currency}` : ""} · connected ${ago(conn.connectedAt)}`
                    : "Connect to create an approved plan in your account as a paused campaign. Markie cannot switch a campaign on."}
            </span>
          </div>
          {google && (
            <div className="row">
              {conn?.practice && <span className="chip medium">Practice, not Google Ads</span>}
              {conn?.test && <span className="chip">Test account</span>}
              {(!conn || conn.invalid) && d.conn?.state !== "choosing" && (
                <a className="button" href="/connect/google-ads">
                  {conn?.invalid ? "Connect again" : google.practice ? "Connect (practice)" : "Connect Google Ads"}
                </a>
              )}
              {d.conn && (
                <form action={disconnectGoogleAds}>
                  <button className="mini quiet">{d.conn.state === "choosing" ? "Cancel" : "Disconnect"}</button>
                </form>
              )}
            </div>
          )}
        </div>
        {conn?.invalid && <p className="post-alert">Google no longer accepts the saved sign-in. Connect again to check or send a plan.</p>}
        {google && d.conn?.state === "choosing" && (
          <form action={chooseGoogleAdsAccount} className="ads-accounts">
            {d.conn.choices.map((c, i) => (
              <label key={c.id}>
                <input type="radio" name="accountId" value={c.id} defaultChecked={i === 0} />
                <span>
                  {c.name} <span className="muted small">· {showAccountId(c.id)}{c.currency ? ` · ${c.currency}` : ""}{c.test ? " · test account" : ""}</span>
                </span>
              </label>
            ))}
            <button className="mini">Use this account</button>
          </form>
        )}
      </section>
      {d.plans.length > 0 && (
        <section className="card">
          <h2>Recent plans</h2>
          <ul className="lib">
            {d.plans.map((p) => (
              <li key={p.id} className={p.id === open?.plan.id ? "current" : undefined}>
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
        </aside>
      </div>
    </>
  );
}
