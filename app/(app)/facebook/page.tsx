import { chooseFacebookPage, disconnectSocial } from "@/app/actions";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { FACEBOOK } from "@/src/facebook/channel";
import { facebookSettings } from "@/src/facebook/oauth";
import { getConnection } from "@/src/facebook/publish";
import { SocialPosts, type SocialPageParams } from "../social/social-posts";

export const metadata = { title: "Facebook" };
export const dynamic = "force-dynamic";

export default async function FacebookPage({ searchParams }: { searchParams: Promise<SocialPageParams> }) {
  const { orgId } = await requireSession();
  const settings = facebookSettings();
  const direct = settings !== null;
  const practice = settings?.practice === true;
  const found = direct ? await getDeps().db.withOrg(orgId, (tx) => getConnection(tx)) : null;
  // A practice Page counts only in practice mode, and a real one only outside it.
  const connection = found && (found.state === "choosing" ? !practice : found.practice === practice) ? found : null;
  const page = connection?.state === "connected" ? connection : null;

  return (
    <SocialPosts
      channel={FACEBOOK}
      path="/facebook"
      orgId={orgId}
      params={await searchParams}
      dailyDrafts={getDeps().facebookDailyDrafts}
      sub="Posts for your Facebook Page, drafted from your product profile and published articles. Nothing is posted until you approve it and press Post."
      practice={practice}
      postingAs={page && !page.invalid ? page.pageName : null}
      activity={{ url: "https://www.facebook.com/", label: "Check your Facebook Page" }}
      composerUrl="https://www.facebook.com/"
      linkPlaceholder="https://www.facebook.com/…"
      copy={{
        errors: {
          "not-connected": "Connect your Facebook Page first.",
          "connect-expired": "Facebook no longer accepts the connection to your Page. Connect again, then post. Nothing was posted.",
          "connect-no-pages": "Facebook was not connected: no Page you can post to was shared with Markie. Sign in again and tick the Page.",
        },
        done: { "choose-page": "Signed in on Facebook. Choose the Page to post to below." },
      }}
      connection={
        direct && (
          <section className="card cta li-connect">
            {connection?.state === "choosing" ? (
              <>
                <div>
                  <strong>Which Page should Markie post to?</strong>
                  <p className="muted small">You manage more than one Page. Markie keeps access to the one you choose and to no other.</p>
                  <div className="row page-choices">
                    {connection.choices.map((c) => (
                      <form key={c.id} action={chooseFacebookPage.bind(null, c.id)}>
                        <button className="secondary">{c.name}</button>
                      </form>
                    ))}
                  </div>
                </div>
                <form action={disconnectSocial.bind(null, "facebook")}>
                  <button className="mini quiet">Cancel</button>
                </form>
              </>
            ) : page ? (
              <>
                <div>
                  <strong>
                    <span className={`dot ${page.invalid ? "off" : "on"}`} />{" "}
                    {page.invalid ? `Facebook no longer accepts the connection to ${page.pageName}` : `Posting to ${page.pageName}${practice ? " (not a real Facebook Page)" : ""}`}
                  </strong>
                  <p className="muted small">
                    {page.invalid
                      ? "This happens when a password changes or Markie is removed on Facebook. Connect again to post from here."
                      : "Approved posts can go straight to this Page, in the Page’s name. Anyone in your organisation on Markie can post to it."}
                  </p>
                </div>
                <div className="row">
                  {page.invalid && (
                    <a className="button" href="/connect/facebook">
                      Connect again
                    </a>
                  )}
                  <form action={disconnectSocial.bind(null, "facebook")}>
                    <button className="mini quiet">Disconnect</button>
                  </form>
                </div>
              </>
            ) : (
              <>
                <div>
                  <strong>Post straight to your Facebook Page</strong>
                  <p className="muted small">
                    Connect a Page you manage and approved posts get a “Post to Facebook” button. You sign in on Facebook and choose the Page there; Markie never sees your password.
                  </p>
                </div>
                <a className="button secondary" href="/connect/facebook">
                  Connect Facebook
                </a>
              </>
            )}
          </section>
        )
      }
    />
  );
}
