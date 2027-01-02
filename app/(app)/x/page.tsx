import { disconnectSocial } from "@/app/actions";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { X } from "@/src/x/channel";
import { xSettings } from "@/src/x/oauth";
import { getConnection } from "@/src/x/publish";
import { SocialPosts, type SocialPageParams } from "../social/social-posts";

export const metadata = { title: "X" };
export const dynamic = "force-dynamic";

export default async function XPage({ searchParams }: { searchParams: Promise<SocialPageParams> }) {
  const { orgId, userId } = await requireSession();
  const settings = xSettings();
  const direct = settings !== null;
  const practice = settings?.practice === true;
  // A practice connection counts only in practice mode, and a real one only outside it.
  const connection = direct ? await getDeps().db.withOrg(orgId, (tx) => getConnection(tx, userId).then((c) => (c && c.practice === practice ? c : null))) : null;
  const handle = connection && !connection.practice ? `@${connection.username}` : null;

  return (
    <SocialPosts
      channel={X}
      path="/x"
      orgId={orgId}
      params={await searchParams}
      dailyDrafts={getDeps().xDailyDrafts}
      sub="Short posts for X (Twitter), drafted from your product profile and published articles. You edit, approve and post them; Markie posts nothing on its own."
      practice={practice}
      postingAs={connection && !connection.invalid ? (handle ?? connection.name) : null}
      activity={{ url: handle ? `https://x.com/${connection!.username}` : "https://x.com/home", label: "Check your X profile" }}
      composerUrl="https://x.com/compose/post"
      linkPlaceholder="https://x.com/you/status/…"
      copy={{
        errors: {
          "not-connected": "Connect your X account first.",
          "connect-expired": "X no longer accepts the sign-in. Connect X again, then post. Nothing was posted.",
          length: "A post must have some text and fit in 280 characters as X counts them (a link counts as 23, an emoji as 2).",
        },
      }}
      crossPost={{ to: "linkedin", label: "Make a LinkedIn version" }}
      connection={
        direct && (
          <section className="card cta li-connect">
            {connection ? (
              <>
                <div>
                  <strong>
                    <span className={`dot ${connection.invalid ? "off" : "on"}`} />{" "}
                    {connection.invalid ? "X connection has run out" : `Posting as ${handle ?? connection.name}${practice ? " (not a real X account)" : ""}`}
                  </strong>
                  <p className="muted small">
                    {connection.invalid
                      ? "X stopped accepting the sign-in. Connect again to post from here."
                      : "Approved posts can go straight to this X account, now or at a time you schedule. X charges the app for each post it publishes."}
                  </p>
                  {connection.limitedUntil && (
                    <p className="post-alert">
                      X’s limit for posting is reached. Markie sends nothing to X before {connection.limitedUntil.toISOString().slice(0, 16).replace("T", " ")} UTC, the time X gave.
                    </p>
                  )}
                </div>
                <div className="row">
                  {connection.invalid && (
                    <a className="button" href="/connect/x">
                      Connect again
                    </a>
                  )}
                  <form action={disconnectSocial.bind(null, "x")}>
                    <button className="mini quiet">Disconnect</button>
                  </form>
                </div>
              </>
            ) : (
              <>
                <div>
                  <strong>Post straight to X</strong>
                  <p className="muted small">Connect your own X account and approved posts get a “Post to X” button. You sign in on X; Markie never sees your password.</p>
                </div>
                <a className="button secondary" href="/connect/x">
                  Connect X
                </a>
              </>
            )}
          </section>
        )
      }
    />
  );
}
