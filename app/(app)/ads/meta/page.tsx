import Link from "next/link";
import { checkMetaAdPlan, chooseMetaAdsAssets, disconnectMetaAds, refreshMetaAdResults, removeMetaAd, saveMetaAd, sendMetaAdPlan, setMetaAdPlanReview, settleMetaAdPlan, startMetaAdsPlan } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader } from "@/app/ui";
import { getConnection } from "@/src/ads/meta/connect";
import { imageNote } from "@/src/ads/meta/image";
import { loadResults } from "@/src/ads/results";
import { AdResults } from "../results";
import { metaAdsSettings } from "@/src/ads/meta/oauth";
import { CONTINUE_DAYS, type Progress } from "@/src/ads/meta/send";
import { CTAS, DESCRIPTION_MAX, HEADLINE_MAX, HEADLINE_RECOMMENDED, IMAGE, isCta, isMetaCountry, META_COUNTRIES, PRIMARY_MAX, PRIMARY_RECOMMENDED } from "@/src/ads/meta/limits";
import { loadMetaPlan } from "@/src/ads/meta/run";
import { plansToday, type PlanRow } from "@/src/ads/run";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { loadSource } from "@/src/social/run";
import { AdSteps, AdsTabs, PlanStatus } from "../tabs";

export const metadata = { title: "Meta ads" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MB = Math.round(IMAGE.maxBytes / 1024 / 1024);
const ERRORS: Record<string, string> = {
  "invalid-input": "That did not go through. The page must be a public https address, the offer needs a sentence, and the budget a number from 1 to 10,000.",
  "no-profile": "Tell Markie what you sell first: fill in “What to look for” on the Reddit page. The ads agent writes from it.",
  "daily-limit": "You have used today’s plans. More are available tomorrow.",
  empty: "An ad needs primary text and a headline. Nothing was saved.",
  "primary-long": `The primary text is longer than ${PRIMARY_MAX} characters. Nothing was saved.`,
  "headline-long": `The headline is longer than ${HEADLINE_MAX} characters. Nothing was saved.`,
  "description-long": `The description is longer than ${DESCRIPTION_MAX} characters. Nothing was saved.`,
  last: "That is the last variation, so it stays.",
  "no-image": "Add an image before approving. A Meta ad cannot run without one.",
  "image-too-large": `That file is larger than ${MB} MB. Nothing was saved.`,
  "image-not-image": "That file is not a JPG or PNG image. Nothing was saved.",
  locked: "This plan is being created in Meta, so it cannot be changed. Finish or give up on the send first.",
  "not-configured": "Creating campaigns in Meta is not set up on this server yet.",
  "connect-denied": "Meta was not connected: the sign-in was cancelled.",
  "connect-state": "Meta was not connected: the sign-in did not come back to the browser it started in. Try again.",
  "connect-failed": "Meta was not connected: Facebook did not complete the sign-in. Try again.",
  "connect-no-accounts": "That Facebook sign-in has no active ad account to use.",
  "connect-no-pages": "That Facebook sign-in has no Facebook Page it may advertise for. An ad needs a Page to run as.",
  "results-soon": "These results were read a few minutes ago. They can be read again 15 minutes after the last read.",
  "results-account": "This campaign was created in a different ad account from the one connected now. Connect that account to read its results.",
  "results-refused": "The ad platform refused the read. Its reason is shown on the plan. The last numbers are kept.",
  "results-no-answer": "The ad platform did not answer. Nothing changed; try again in a minute.",
  "send-not-connected": "Connect a Meta ad account first.",
  "send-expired": "Meta no longer accepts the saved sign-in. Connect again, then continue.",
  "send-not-ready": "This plan is not ready to create: it has to be approved, then checked with Meta, with no changes in between.",
  "send-cap": "You have sent today’s campaigns. More are available tomorrow.",
  "check-refused": "Meta found a problem with this plan. Nothing was created. Its reason is shown on the plan.",
  "send-refused": "Meta refused the campaign. Nothing was created. Its reason is shown on the plan.",
  "send-stopped": "Meta refused one step, so the campaign is only partly created. Everything made so far is paused. The reason is shown on the plan.",
  "send-unconfirmed": "Meta gave no clear answer on one step. Press Continue to ask again: Meta will not create anything twice.",
  "image-too-small": `That image is less than ${IMAGE.minWidth} pixels wide, which is Meta’s minimum. Nothing was saved.`,
};
const DONE: Record<string, string> = {
  saved: "Saved. The plan is back in draft: approve it again when you are happy with it.",
  removed: "Removed. The plan is back in draft.",
  image: "Image saved. The plan is in draft until you approve it.",
  approved: "Approved. Nothing has been sent anywhere yet.",
  draft: "Back in draft.",
  connected: "Meta is connected.",
  choose: "Signed in. Choose the ad account and the Page to use.",
  disconnected: "Meta is disconnected. Campaigns already created stay in Meta.",
  checked: "Meta checked the campaign and found no problems. Nothing has been created yet.",
  results: "Results read.",
  sent: "The campaign is created, paused. It spends nothing until you switch it on in Meta Ads Manager.",
  settled: "Noted.",
  "gave-up": "The send is ended. Anything already created stays in Meta, paused: delete it in Ads Manager if you do not want it.",
};
const PRACTICE_DONE: Record<string, string> = {
  connected: "A practice ad account and Page are connected. Nothing here reaches Meta.",
  checked: "Practice check passed. Meta was not asked, and nothing has been created.",
  sent: "Practice send recorded. Nothing was created in Meta.",
};
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function MetaAdsPage({ searchParams }: { searchParams: Promise<{ plan?: string; error?: string; done?: string }> }) {
  const { orgId } = await requireSession();
  const params = await searchParams;
  const { adsDailyPlans } = getDeps();

  const d = await getDeps().db.withOrg(orgId, async (tx) => {
    const plans = await tx.query<Pick<PlanRow, "id" | "status" | "review" | "page_url" | "campaign_name" | "error" | "created_at">>(
      `select id, status, review, page_url, campaign_name, error, created_at from ad_plans where network = 'meta' order by created_at desc limit 10`,
    );
    const wanted = params.plan && UUID.test(params.plan) ? params.plan : plans.find((p) => p.status === "completed")?.id;
    return { source: await loadSource(tx), used: await plansToday(tx), plans, open: wanted ? await loadMetaPlan(tx, wanted, CONTINUE_DAYS) : null, conn: await getConnection(tx), results: wanted ? await loadResults(tx, wanted) : null };
  });

  const running = d.plans.find((p) => ["queued", "researching", "writing"].includes(p.status));
  const left = Math.max(0, adsDailyPlans - d.used);
  const open = d.open?.plan.status === "completed" ? d.open : null;
  const plan = open?.plan;
  const back = plan ? `/ads/meta?plan=${plan.id}` : "/ads/meta";
  const host = plan && URL.canParse(plan.page_url) ? new URL(plan.page_url).hostname.replace(/^www\./, "") : "";
  const button = plan && isCta(plan.cta) ? CTAS[plan.cta] : CTAS.LEARN_MORE;
  const note = open?.image ? imageNote(open.image.width, open.image.height) : null;
  const meta = metaAdsSettings();
  // A practice connection counts only in practice mode, and a real one only outside it.
  const conn = d.conn?.state === "connected" && meta && d.conn.practice === meta.practice ? d.conn : null;
  const done = { ...DONE, ...(conn?.practice ? PRACTICE_DONE : {}) };
  const checked = Boolean(plan && conn && plan.checked_at && plan.decided_at && plan.checked_at >= plan.decided_at && plan.checked_customer === conn.accountId);
  const progress = (plan?.send_progress ?? null) as Progress | null;
  const stepsDone = progress ? [progress.campaign, progress.adset, progress.imageHash, ...Object.values(progress.ads).flatMap((a) => [a.creative, a.ad])].filter(Boolean).length : 0;
  const stepsTotal = 3 + (open?.ads.length ?? 0) * 2;
  const canContinue = Boolean(open?.canContinue);
  const flagged = open?.ads.filter((a) => a.checks.length > 0).length ?? 0;
  // The image address changes when the image does, so a replaced image is not shown from the browser's memory.
  const imageSrc = plan && open?.image ? `/ads/meta/image?plan=${plan.id}&v=${new Date(open.image.created_at).getTime()}` : null;

  return (
    <>
      <AutoRefresh active={Boolean(running)} />
      <PageHeader
        crumbs={[{ label: "Ads", href: "/ads" }, { label: "Facebook and Instagram" }]}
        title="Ads"
        sub="An image ad for the Facebook feed: Markie writes the text in a few variations, you add the image, review and approve, then create it in your Meta ad account as a paused campaign. Markie never switches a campaign on and spends nothing."
      />
      <AdsTabs active="meta" />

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
              <h2>Plan a Facebook and Instagram ad</h2>
              <span className="muted small">
                Written for {d.source.product.name} · {left} of {adsDailyPlans} ad plans left today (shared with Google Search)
              </span>
            </div>
            <span className="ads-new-toggle" aria-hidden="true" />
          </summary>
          <form action={startMetaAdsPlan} className="li-form">
            <div className="ads-two">
              <label className="li-about">
                <span className="small muted">Page the ad sends people to</span>
                <input name="pageUrl" required maxLength={500} placeholder="https://yoursite.com/pricing" />
              </label>
              <label className="li-about">
                <span className="small muted">What should a visitor do there?</span>
                <input name="conversion" required minLength={3} maxLength={200} placeholder="Start a free trial" />
              </label>
            </div>
            <label className="li-about">
              <span className="small muted">What does that page offer? Markie does not open the page, so say it here.</span>
              <textarea name="offer" required minLength={10} maxLength={600} rows={3} placeholder="What it is, who it is for, and anything true you want the ad to say (a price, a trial, a number)." />
            </label>
            <div className="li-row">
              <label className="li-field ads-budget">
                <span className="small muted">Daily budget, in your ad account’s currency</span>
                <input name="dailyBudget" type="number" required min={1} max={10000} step="0.01" defaultValue={20} />
              </label>
              <label className="li-field">
                <span className="small muted">Show the ad in</span>
                <select name="country" defaultValue="US" className="ads-select">
                  {Object.entries(META_COUNTRIES).map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="li-field">
                <span className="small muted">Button under the ad</span>
                <select name="cta" defaultValue="LEARN_MORE" className="ads-select">
                  {Object.entries(CTAS).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button disabled={Boolean(running) || left === 0}>{running ? "Writing…" : "Write the ad"}</button>
            </div>
          </form>
        </details>
      )}


      {running && (
        <section className="card">
          <strong>Writing the ad for {running.page_url}</strong>
          <p className="muted small">This takes under a minute. The page updates when it is ready.</p>
        </section>
      )}
      {d.plans[0]?.status === "failed" && (
        <p className="card warn">
          The last plan {ago(d.plans[0].created_at)} did not finish: {d.plans[0].error ?? "something went wrong"}
        </p>
      )}

      {open && plan && (
        <>
          <section className="card">
            <div className="card-head">
              <div>
                <h2 className="ads-title">
                  {plan.campaign_name} <PlanStatus review={plan.review} sendStatus={plan.send_status} />
                </h2>
                <span className="muted small">
                  For <a href={plan.page_url} target="_blank" rel="noopener noreferrer">{plan.page_url}</a> · made {ago(plan.created_at)} ·{" "}
                  {plan.review === "approved" ? `approved by ${plan.decided_by ?? "you"}` : "draft, not approved"}
                </span>
              </div>
              {plan.send_status ? null : plan.review === "approved" ? (
                <form action={setMetaAdPlanReview.bind(null, plan.id, "draft")}>
                  <button className="mini quiet">Back to draft</button>
                </form>
              ) : (
                <form action={setMetaAdPlanReview.bind(null, plan.id, "approved")}>
                  <button disabled={!open.image}>Approve plan</button>
                </form>
              )}
            </div>
            <AdSteps approved={plan.review === "approved"} checked={checked} sendStatus={plan.send_status} platform="Meta" />
            <div className="dash-facts ads-facts">
              <div>
                <strong>{money(Number(plan.daily_budget))}</strong>
                <span className="muted small">a day, the budget you set</span>
              </div>
              <div>
                <strong>{isMetaCountry(plan.country) ? META_COUNTRIES[plan.country] : plan.country}</strong>
                <span className="muted small">where the ad would show</span>
              </div>
              <div>
                <strong>{open.ads.length}</strong>
                <span className="muted small">{open.ads.length === 1 ? "variation" : "variations"} of the text, one image</span>
              </div>
              <div>
                <strong>{button}</strong>
                <span className="muted small">the button under the ad</span>
              </div>
            </div>
            {flagged > 0 && (
              <p className="post-alert">
                {flagged} {flagged === 1 ? "variation has" : "variations have"} something to check before you approve. It is marked below.
              </p>
            )}


            {plan.send_status === "sent" && (
              <div className="ads-send">
                <strong>{plan.sent_via === "practice" ? "Practice send: nothing is in Meta" : "Created in Meta, paused"}</strong>
                <p className="small muted">
                  {plan.sent_at ? ago(plan.sent_at) : ""} by {plan.sent_by ?? "you"}
                  {plan.sent_via === "api" && plan.remote_account_name ? ` in ${plan.remote_account_name} (${plan.remote_customer})` : ""}
                  {plan.remote_campaign ? ` · campaign id ${plan.remote_campaign}` : ""}.{" "}
                  {plan.sent_via === "api" && "It spends nothing until you switch it on in Meta Ads Manager. Meta may review the ads while they are paused."}
                </p>
                {plan.sent_via === "api" && (
                  <a className="button" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener noreferrer">
                    Open Meta Ads Manager
                  </a>
                )}
              </div>
            )}
            {plan.send_status === "sent" && d.results && (
              <AdResults
                plan={plan}
                results={d.results}
                platform="Meta"
                clicksLabel="link clicks"
                currency={plan.sent_via === "api" ? (conn?.currency ?? "") : ""}
                canRefresh={Boolean(conn && !conn.invalid)}
                refresh={refreshMetaAdResults.bind(null, plan.id)}
                when={ago}
              />
            )}
            {plan.send_status === "sending" && <p className="ads-send small muted">Creating in Meta… {stepsDone} of {stepsTotal} steps done.</p>}
            {(plan.send_status === "stopped" || plan.send_status === "unconfirmed") && (
              <div className="ads-send">
                <strong>{plan.send_status === "stopped" ? "Partly created in Meta" : "Waiting on an unclear answer from Meta"}</strong>
                <p className="post-alert">
                  {stepsDone} of {stepsTotal} steps are done{progress?.campaign && plan.sent_via === "api" ? ` (campaign id ${progress.campaign})` : ""}. Everything made so far is paused and cannot spend.
                  {plan.send_error ? ` Meta said: ${plan.send_error}` : ""}
                </p>
                <p className="small muted">
                  {canContinue
                    ? "Continue picks up at the step that stopped. Each request carries a key Meta remembers, so nothing is created twice."
                    : `More than ${CONTINUE_DAYS} days have passed, so Meta no longer remembers this send and Markie will not repeat it. Look in Ads Manager.`}
                </p>
                <div className="row start">
                  {canContinue && conn && !conn.invalid && (
                    <form action={sendMetaAdPlan.bind(null, plan.id)}>
                      <button>Continue</button>
                    </form>
                  )}
                  {plan.send_status === "unconfirmed" && !canContinue && (
                    <form action={settleMetaAdPlan.bind(null, plan.id, "sent")}>
                      <button className="mini">The campaign is complete in Meta</button>
                    </form>
                  )}
                  <form action={settleMetaAdPlan.bind(null, plan.id, "not-sent")}>
                    <button className="mini quiet">Give up on this send</button>
                  </form>
                </div>
                <p className="small muted">Giving up deletes nothing in Meta: what was created stays there, paused, for you to delete in Ads Manager.</p>
              </div>
            )}
            {plan.review === "approved" && !plan.send_status && meta && (
              <div className="ads-send">
                <strong>Create it in Meta</strong>
                {(plan.send_error || plan.check_error) && <p className="post-alert">Meta said: {plan.send_error ?? plan.check_error}</p>}
                {!conn || conn.invalid ? (
                  <p className="small muted">Connect a Meta ad account above to create this plan there as a paused campaign.</p>
                ) : checked ? (
                  <>
                    <p className="small muted">
                      {conn.practice ? "Practice check passed (Meta was not asked). This is what would be created:" : "Meta checked the campaign and found no problems. This is what will be created:"}
                    </p>
                    <dl className="ads-confirm">
                      <dt>Ad account</dt>
                      <dd>{conn.practice ? `${conn.accountName}: nothing is sent to Meta` : `${conn.accountName} (${conn.accountId})`}</dd>
                      <dt>Runs as</dt>
                      <dd>{conn.pageName}</dd>
                      <dt>Campaign</dt>
                      <dd>{plan.campaign_name}, objective Traffic (link clicks)</dd>
                      <dt>Daily budget</dt>
                      <dd>
                        {money(Number(plan.daily_budget))} {conn.currency}
                      </dd>
                      <dt>Shown to</dt>
                      <dd>People in {isMetaCountry(plan.country) ? META_COUNTRIES[plan.country] : plan.country}, chosen by Meta’s automatic audience, in the Facebook feed only</dd>
                      <dt>Bidding</dt>
                      <dd>Lowest cost, no cap on the price of a click</dd>
                      <dt>Contents</dt>
                      <dd>
                        1 ad set, 1 image, {open.ads.length} {open.ads.length === 1 ? "ad" : "ads"} with the “{button}” button
                      </dd>
                      <dt>Declaration</dt>
                      <dd>Sent to Meta as none of its special ad categories (housing, employment, financial products, politics)</dd>
                      <dt>Status</dt>
                      <dd>Everything is created paused. You switch it on in Meta Ads Manager.</dd>
                    </dl>
                    <p className="small muted">
                      Meta takes this in {stepsTotal} separate requests. Only the first could be checked in advance, so a later one can still be refused (a budget under Meta’s minimum, for example). If that happens, what was made stays paused and you can continue or give up.
                    </p>
                    <form action={sendMetaAdPlan.bind(null, plan.id)}>
                      <button>{conn.practice ? "Create paused campaign (practice)" : "Create paused campaign"}</button>
                    </form>
                  </>
                ) : (
                  <>
                    <p className="small muted">
                      {conn.practice ? "Practice mode: the check and the send are simulated. Nothing reaches Meta." : "First Meta checks the campaign without creating anything. You confirm on the next step."}
                    </p>
                    <form action={checkMetaAdPlan.bind(null, plan.id)}>
                      <button className="mini">{conn.practice ? "Check (practice)" : "Check with Meta"}</button>
                    </form>
                  </>
                )}
              </div>
            )}

            <div className="ads-send meta-image">
              {imageSrc ? (
                // eslint-disable-next-line @next/next/no-img-element -- a private, per-organisation image served by a route, not a static asset
                <img className="meta-thumb" src={imageSrc} alt="The ad’s image" />
              ) : (
                <div className="meta-thumb empty muted small" aria-hidden="true">
                  4:5
                </div>
              )}
              <div className="meta-image-body">
              <strong>The image</strong>
              {open.image ? (
                <p className="small muted">
                  {open.image.width} × {open.image.height} · {open.image.mime === "image/png" ? "PNG" : "JPG"} · {(open.image.size / 1024 / 1024).toFixed(1)} MB · added {ago(open.image.created_at)}
                </p>
              ) : (
                <p className="small muted">No image yet. A Meta ad needs one, and Markie does not make images: upload your own.</p>
              )}
              {note && <p className="post-alert">{note}</p>}
              <form action={`/ads/meta/image?plan=${plan.id}`} method="post" encType="multipart/form-data" className="row start">
                <input type="file" name="image" accept="image/jpeg,image/png" required aria-label="Image file" />
                <button className="mini">{open.image ? "Replace image" : "Upload image"}</button>
              </form>
              <p className="small muted">
                JPG or PNG, at least {IMAGE.minWidth} pixels wide, up to {MB} MB. Meta recommends 4:5 (1440 × 1800) for the feed. Use an image you have the right to advertise with.
              </p>
              </div>
            </div>
          </section>

          <div className="meta-gallery-head">
            <h2>Ad variations</h2>
            <span className="muted small">
              {open.ads.length} to compare. Each preview is a sketch of the Facebook feed, not Meta’s own preview; the Page name will be the Facebook Page you connect.
            </span>
          </div>
          <div className="meta-gallery">
          {open.ads.map((ad) => (
            <section key={ad.id} className="card meta-variation">
              <div className="card-head">
                <div>
                  <h2 className="ads-title">
                    <span className="ads-num" aria-hidden="true">
                      {ad.position}
                    </span>
                    Variation {ad.position}
                  </h2>
                  <span className="muted small">
                    <span title={`Meta recommends ${PRIMARY_RECOMMENDED.min} to ${PRIMARY_RECOMMENDED.max} characters of primary text and up to ${HEADLINE_RECOMMENDED} for the headline`}>
                      Text {[...ad.primary_text].length} of {PRIMARY_RECOMMENDED.min} to {PRIMARY_RECOMMENDED.max} · headline {[...ad.headline].length}/{HEADLINE_RECOMMENDED}
                    </span>
                    {ad.edited && " · edited by you"}
                  </span>
                </div>
                <form action={removeMetaAd.bind(null, ad.id, back)}>
                  <button className="mini quiet" disabled={open.ads.length === 1}>
                    Remove
                  </button>
                </form>
              </div>
              {ad.checks.length > 0 && (
                <ul className="post-checks">
                  {ad.checks.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              )}
              <div className="ads-cols">
                <div>
                  <div className="meta-preview">
                    <div className="meta-preview-head">
                      <span className="meta-preview-avatar" aria-hidden="true">
                        {(d.source?.product.name ?? "Y").slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <strong>{d.source?.product.name ?? "Your Page"}</strong>
                        <span className="muted small">Sponsored</span>
                      </div>
                    </div>
                    <p className="meta-preview-text">{ad.primary_text}</p>
                    {imageSrc ? (
                      // eslint-disable-next-line @next/next/no-img-element -- a private, per-organisation image served by a route, not a static asset
                      <img src={imageSrc} alt="The ad’s image" width={open.image!.width} height={open.image!.height} />
                    ) : (
                      <div className="meta-preview-empty muted small">Your image goes here</div>
                    )}
                    <div className="meta-preview-foot">
                      <div>
                        <span className="muted small">{host}</span>
                        <strong>{ad.headline}</strong>
                        {ad.description && <span className="muted small">{ad.description}</span>}
                      </div>
                      <span className="meta-preview-button">{button}</span>
                    </div>
                    <div className="meta-preview-actions muted small" aria-hidden="true">
                      <span>Like</span>
                      <span>Comment</span>
                      <span>Share</span>
                    </div>
                  </div>
                </div>
                <form action={saveMetaAd.bind(null, ad.id, back)} className="ads-edit">
                  <h3>Edit the text</h3>
                  <label>
                    Primary text, above the image
                    <textarea name="primaryText" rows={5} maxLength={PRIMARY_MAX} defaultValue={ad.primary_text} required />
                  </label>
                  <label>
                    Headline, under the image
                    <input name="headline" maxLength={HEADLINE_MAX} defaultValue={ad.headline} required />
                  </label>
                  <label>
                    Description, under the headline (optional)
                    <input name="description" maxLength={DESCRIPTION_MAX} defaultValue={ad.description} />
                  </label>
                  <button className="mini">Save text</button>
                </form>
              </div>
            </section>
          ))}
          </div>
        </>
      )}

        </div>
        <aside className="ads-rail">
      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              <span className={`ads-dot${conn && !conn.invalid ? " on" : ""}`} aria-hidden="true" />
              Meta ad account
            </h2>
            <span className="muted small">
              {!meta
                ? "Not set up on this server yet. You can still write and approve a plan."
                : d.conn?.state === "choosing"
                  ? "Signed in. Choose the ad account campaigns are created in and the Page the ads run as."
                  : conn
                    ? `${conn.accountName}${conn.practice ? "" : ` · ${conn.accountId}`}${conn.currency ? ` · ${conn.currency}` : ""} · ads run as ${conn.pageName} · connected ${ago(conn.connectedAt)}`
                    : "Connect to create an approved plan in your ad account as a paused campaign. Markie cannot switch a campaign on."}
            </span>
          </div>
          {meta && (
            <div className="row">
              {conn?.practice && <span className="chip medium">Practice, not Meta</span>}
              {(!conn || conn.invalid) && d.conn?.state !== "choosing" && (
                <a className="button" href="/connect/meta-ads">
                  {conn?.invalid ? "Connect again" : meta.practice ? "Connect (practice)" : "Connect Meta Ads"}
                </a>
              )}
              {d.conn && (
                <form action={disconnectMetaAds}>
                  <button className="mini quiet">{d.conn.state === "choosing" ? "Cancel" : "Disconnect"}</button>
                </form>
              )}
            </div>
          )}
        </div>
        {conn?.invalid && <p className="post-alert">Meta no longer accepts the saved sign-in (it lasts about 60 days). Connect again to check, create or continue.</p>}
        {meta && d.conn?.state === "choosing" && (
          <form action={chooseMetaAdsAssets} className="ads-accounts">
            <strong className="small">Ad account</strong>
            {d.conn.accounts.map((a, i) => (
              <label key={a.id}>
                <input type="radio" name="accountId" value={a.id} defaultChecked={i === 0} />
                <span>
                  {a.name} <span className="muted small">· {a.id}{a.currency ? ` · ${a.currency}` : ""}</span>
                </span>
              </label>
            ))}
            <strong className="small">Facebook Page the ads run as</strong>
            {d.conn.pages.map((p, i) => (
              <label key={p.id}>
                <input type="radio" name="pageId" value={p.id} defaultChecked={i === 0} />
                <span>{p.name}</span>
              </label>
            ))}
            <button className="mini">Use these</button>
          </form>
        )}
      </section>
      {d.plans.length > 0 && (
        <section className="card">
          <h2>Recent plans</h2>
          <ul className="lib">
            {d.plans.map((p) => (
              <li key={p.id} className={p.id === open?.plan.id ? "current" : undefined}>
                {p.status === "completed" ? <Link href={`/ads/meta?plan=${p.id}`}>{p.page_url}</Link> : <span>{p.page_url}</span>}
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
