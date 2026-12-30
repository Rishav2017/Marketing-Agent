import { disconnectSocial } from "@/app/actions";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { LINKEDIN } from "@/src/linkedin/channel";
import { linkedinSettings } from "@/src/linkedin/oauth";
import { getConnection } from "@/src/linkedin/publish";
import { SocialPosts, type SocialPageParams } from "../social/social-posts";

export const metadata = { title: "LinkedIn" };
export const dynamic = "force-dynamic";

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default async function LinkedInPage({ searchParams }: { searchParams: Promise<SocialPageParams> }) {
  const { orgId, userId } = await requireSession();
  const settings = linkedinSettings();
  const direct = settings !== null;
  const practice = settings?.practice === true;
  // A practice connection counts only in practice mode, and a real one only outside it.
  const connection = direct ? await getDeps().db.withOrg(orgId, (tx) => getConnection(tx, userId).then((c) => (c && c.practice === practice ? c : null))) : null;

  return (
    <SocialPosts
      channel={LINKEDIN}
      path="/linkedin"
      orgId={orgId}
      params={await searchParams}
      dailyDrafts={getDeps().linkedinDailyDrafts}
      sub="Posts drafted from your product profile and published articles. You edit, approve and post them; Markie posts nothing."
      practice={practice}
      postingAs={connection && !connection.expired ? connection.memberName : null}
      activity={{ url: "https://www.linkedin.com/in/me/recent-activity/all/", label: "Check your LinkedIn activity" }}
      composerUrl="https://www.linkedin.com/feed/?shareActive=true"
      linkPlaceholder="https://www.linkedin.com/posts/…"
      copy={{ errors: { "not-connected": "Connect your LinkedIn account first." } }}
      crossPost={{ to: "facebook", label: "Make a Facebook version" }}
      connection={
        direct && (
          <section className="card cta li-connect">
            {connection ? (
              <>
                <div>
                  <strong>
                    <span className={`dot ${connection.expired ? "off" : "on"}`} />{" "}
                    {connection.expired ? "LinkedIn connection has run out" : `Posting as ${connection.memberName}${practice ? " (not a real LinkedIn account)" : ""}`}
                  </strong>
                  <p className="muted small">
                    {connection.expired
                      ? "LinkedIn connections last 60 days. Connect again to post from here."
                      : `Approved posts can go straight to this LinkedIn profile. LinkedIn asks you to connect again after ${day(connection.expiresAt)}.`}
                  </p>
                </div>
                <div className="row">
                  {connection.expired && (
                    <a className="button" href="/connect/linkedin">
                      Connect again
                    </a>
                  )}
                  <form action={disconnectSocial.bind(null, "linkedin")}>
                    <button className="mini quiet">Disconnect</button>
                  </form>
                </div>
              </>
            ) : (
              <>
                <div>
                  <strong>Post straight to LinkedIn</strong>
                  <p className="muted small">Connect your own LinkedIn account and approved posts get a “Post to LinkedIn” button. You sign in on LinkedIn; Markie never sees your password.</p>
                </div>
                <a className="button secondary" href="/connect/linkedin">
                  Connect LinkedIn
                </a>
              </>
            )}
          </section>
        )
      }
    />
  );
}
