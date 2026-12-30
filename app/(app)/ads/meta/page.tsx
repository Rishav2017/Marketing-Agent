import Link from "next/link";
import { removeMetaAd, saveMetaAd, setMetaAdPlanReview, startMetaAdsPlan } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader } from "@/app/ui";
import { imageNote } from "@/src/ads/meta/image";
import { CTAS, DESCRIPTION_MAX, HEADLINE_MAX, HEADLINE_RECOMMENDED, IMAGE, isCta, isMetaCountry, META_COUNTRIES, PRIMARY_MAX, PRIMARY_RECOMMENDED } from "@/src/ads/meta/limits";
import { loadMetaPlan } from "@/src/ads/meta/run";
import { plansToday, type PlanRow } from "@/src/ads/run";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { loadSource } from "@/src/social/run";
import { AdsTabs } from "../tabs";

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
  "image-too-small": `That image is less than ${IMAGE.minWidth} pixels wide, which is Meta’s minimum. Nothing was saved.`,
};
const DONE: Record<string, string> = {
  saved: "Saved. The plan is back in draft: approve it again when you are happy with it.",
  removed: "Removed. The plan is back in draft.",
  image: "Image saved. The plan is in draft until you approve it.",
  approved: "Approved. Creating it in a Meta ad account is the next part to be built; nothing has been sent anywhere.",
  draft: "Back in draft.",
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
    return { source: await loadSource(tx), used: await plansToday(tx), plans, open: wanted ? await loadMetaPlan(tx, wanted) : null };
  });

  const running = d.plans.find((p) => ["queued", "researching", "writing"].includes(p.status));
  const left = Math.max(0, adsDailyPlans - d.used);
  const open = d.open?.plan.status === "completed" ? d.open : null;
  const plan = open?.plan;
  const back = plan ? `/ads/meta?plan=${plan.id}` : "/ads/meta";
  const host = plan && URL.canParse(plan.page_url) ? new URL(plan.page_url).hostname.replace(/^www\./, "") : "";
  const button = plan && isCta(plan.cta) ? CTAS[plan.cta] : CTAS.LEARN_MORE;
  const note = open?.image ? imageNote(open.image.width, open.image.height) : null;
  const flagged = open?.ads.filter((a) => a.checks.length > 0).length ?? 0;
  // The image address changes when the image does, so a replaced image is not shown from the browser's memory.
  const imageSrc = plan && open?.image ? `/ads/meta/image?plan=${plan.id}&v=${new Date(open.image.created_at).getTime()}` : null;

  return (
    <>
      <AutoRefresh active={Boolean(running)} />
      <PageHeader
        crumbs={[{ label: "Ads", href: "/ads" }, { label: "Facebook and Instagram" }]}
        title="Ads"
        sub="An image ad for Facebook and Instagram feeds: Markie writes the text in a few variations, you add the image, review and approve. No ad account is connected yet, so nothing is sent anywhere and nothing is spent."
      />
      <AdsTabs active="meta" />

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
              <h2>Plan a Facebook and Instagram ad</h2>
              <span className="muted small">
                Written for {d.source.product.name} · {left} of {adsDailyPlans} ad plans left today (shared with Google Search)
              </span>
            </div>
          </div>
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
        </section>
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
                <h2>{plan.campaign_name}</h2>
                <span className="muted small">
                  For <a href={plan.page_url} target="_blank" rel="noopener noreferrer">{plan.page_url}</a> · made {ago(plan.created_at)} ·{" "}
                  {plan.review === "approved" ? `approved by ${plan.decided_by ?? "you"}` : "draft, not approved"}
                </span>
              </div>
              {plan.review === "approved" ? (
                <form action={setMetaAdPlanReview.bind(null, plan.id, "draft")}>
                  <button className="mini quiet">Back to draft</button>
                </form>
              ) : (
                <form action={setMetaAdPlanReview.bind(null, plan.id, "approved")}>
                  <button disabled={!open.image}>Approve plan</button>
                </form>
              )}
            </div>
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

            <div className="ads-send">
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
          </section>

          {open.ads.map((ad) => (
            <section key={ad.id} className="card">
              <div className="card-head">
                <div>
                  <h2>Variation {ad.position}</h2>
                  <span className="muted small">
                    Primary text {[...ad.primary_text].length} characters (Meta recommends {PRIMARY_RECOMMENDED.min} to {PRIMARY_RECOMMENDED.max}) · headline {[...ad.headline].length}/{HEADLINE_RECOMMENDED}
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
                  <h3>Roughly how it looks in the feed</h3>
                  <div className="meta-preview">
                    <div className="meta-preview-head">
                      <strong>{d.source?.product.name ?? "Your Page"}</strong>
                      <span className="muted small">Sponsored</span>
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
                  </div>
                  <p className="small muted">A sketch, not Meta’s own preview. The Page name will be the Facebook Page you connect later.</p>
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
        </>
      )}

      {d.plans.length > 0 && (
        <section className="card">
          <h2>Recent plans</h2>
          <ul className="lib">
            {d.plans.map((p) => (
              <li key={p.id}>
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
    </>
  );
}
