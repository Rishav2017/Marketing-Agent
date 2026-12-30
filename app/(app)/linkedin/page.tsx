import Link from "next/link";
import { disconnectLinkedIn, publishLinkedInPost, rewriteLinkedInPost, saveLinkedInPost, setLinkedInPostStatus, startLinkedInBatch } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { isTone, MAX_POST_CHARS, TONE_LABELS, TONES } from "@/src/linkedin/draft";
import { linkedinSettings } from "@/src/linkedin/oauth";
import { getConnection } from "@/src/linkedin/publish";
import { draftsToday, isPostStatus, loadSource, MAX_REWRITES, POST_COLUMNS, STALE_POSTING_MINUTES, type PostRow, type PostStatus } from "@/src/linkedin/run";
import { CopyAndOpen, PostEditor } from "./post-editor";

export const metadata = { title: "LinkedIn" };
export const dynamic = "force-dynamic";

const TABS: { status: PostStatus; label: string; empty: string }[] = [
  { status: "draft", label: "To review", empty: "No drafts waiting. Write some above." },
  { status: "approved", label: "Approved", empty: "Nothing approved yet. Approve a draft and it waits here until you post it." },
  { status: "posted", label: "Posted", empty: "Nothing marked as posted yet." },
  { status: "dismissed", label: "Dismissed", empty: "Nothing dismissed." },
];
const ERRORS: Record<string, string> = {
  "invalid-input": "That did not go through. Check the form and try again.",
  "no-profile": "Tell Markie what you sell first: fill in “What to look for” on the Reddit page. The LinkedIn agent writes from it.",
  "daily-limit": "You have used today’s drafts. More are available tomorrow.",
  length: `A post must have some text and at most ${MAX_POST_CHARS.toLocaleString("en-US")} characters.`,
  "rewrite-limit": `That draft has been rewritten ${MAX_REWRITES} times. Edit it by hand, or dismiss it and write a new one.`,
  "rewrite-failed": "The rewrite did not come back in a usable shape. The draft is unchanged. Try again.",
  budget: "That batch of drafts has used its budget, so it cannot be rewritten again. Edit it by hand.",
  "post-link": "That is not a link to a LinkedIn post. Leave it empty or paste the post’s link.",
  "not-configured": "Direct posting is not set up on this Markie yet. Use “Copy and open LinkedIn”.",
  "not-connected": "Connect your LinkedIn account first.",
  "post-gone": "That post was already sent, or is no longer approved, so nothing was sent this time.",
  "connect-expired": "Your LinkedIn connection has run out. Connect again, then post. Nothing was posted.",
  "connect-denied": "LinkedIn was not connected: the sign-in was cancelled.",
  "connect-state": "LinkedIn was not connected: the sign-in did not start from this browser. Try again.",
  "connect-scopes": "LinkedIn was not connected: permission to post was not given.",
  "connect-failed": "LinkedIn was not connected: LinkedIn did not complete the sign-in. Try again.",
  "post-cap": "You have reached today’s limit for posting through Markie. Post it tomorrow, or use “Copy and open LinkedIn”.",
  "post-rejected": "LinkedIn refused the post, so nothing was posted. The reason is shown on the post.",
  "post-unconfirmed": "LinkedIn did not answer, so Markie cannot tell whether the post went out. Check your LinkedIn, then say which it was on the post below. It will not be sent again.",
};
const DONE: Record<string, string> = {
  saved: "Your edits are saved.",
  rewritten: "Rewritten. Check it reads the way you want.",
  approved: "Approved. It is under Approved, ready to post.",
  posted: "Marked as posted.",
  dismissed: "Dismissed.",
  draft: "Moved back to drafts.",
  connected: "LinkedIn is connected. Approved posts now have a “Post to LinkedIn” button.",
  disconnected: "LinkedIn is disconnected.",
  published: "Posted.",
};

type Batch = { id: string; status: string; wanted: number; written: number; topic: string | null; stopped_early: string | null; error: string | null; created_at: Date };

const ACTIVITY = "https://www.linkedin.com/in/me/recent-activity/all/";
const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default async function LinkedInPage({ searchParams }: { searchParams: Promise<{ show?: string; error?: string; done?: string; batch?: string }> }) {
  const { orgId, userId } = await requireSession();
  const settings = linkedinSettings();
  const direct = settings !== null;
  const practice = settings?.practice === true;
  const params = await searchParams;
  const show: PostStatus = isPostStatus(params.show) ? params.show : "draft";
  const { linkedinDailyDrafts } = getDeps();

  const d = await getDeps().db.withOrg(orgId, async (tx) => ({
    source: await loadSource(tx),
    // A practice connection counts only in practice mode, and a real one only outside it.
    connection: direct ? await getConnection(tx, userId).then((c) => (c && c.practice === practice ? c : null)) : null,
    used: await draftsToday(tx),
    latest: (
      await tx.query<Batch>(
        `select b.id, b.status, b.wanted, b.topic, b.stopped_early, b.error, b.created_at,
                (select count(*) from linkedin_posts p where p.batch_id = b.id)::int as written
           from linkedin_batches b order by b.created_at desc limit 1`,
      )
    )[0],
    counts: await tx.query<{ status: string; n: number }>(`select status, count(*)::int as n from linkedin_posts group by 1`),
    // A post on its way to LinkedIn, or whose outcome is not known, stays with the approved ones.
    posts: await tx.query<PostRow & { in_flight: boolean }>(
      `select ${POST_COLUMNS}, (status = 'posting' and publish_started_at > now() - make_interval(mins => $2)) as in_flight
         from linkedin_posts where status = any($1::text[]) order by coalesce(decided_at, created_at) desc, position limit 50`,
      [show === "approved" ? ["approved", "posting", "unconfirmed"] : [show], STALE_POSTING_MINUTES],
    ),
  }));

  const working = d.latest?.status === "queued" || d.latest?.status === "drafting";
  const left = Math.max(0, linkedinDailyDrafts - d.used);
  const back = show === "draft" ? "/linkedin" : `/linkedin?show=${show}`;
  const one = (status: string) => d.counts.find((c) => c.status === status)?.n ?? 0;
  const count = (status: string) => (status === "approved" ? one("approved") + one("posting") + one("unconfirmed") : one(status));
  const canPost = d.connection !== null && !d.connection.expired;
  const tab = TABS.find((t) => t.status === show)!;

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "LinkedIn" }]}
        title="LinkedIn"
        sub="Posts drafted from your product profile and published articles. You edit, approve and post them; Markie posts nothing."
      />

      {practice && (
        <p className="card practice">
          <strong>Practice mode.</strong> Connecting and posting are simulated. Nothing on this page is sent to LinkedIn.
        </p>
      )}
      {params.error && ERRORS[params.error] && <p className="card warn">{ERRORS[params.error]}</p>}
      {!params.error && params.done && DONE[params.done] && <p className="card ok-note">{DONE[params.done]}</p>}

      {!d.source ? (
        <section className="card cta">
          <div>
            <h2>Start with your product profile</h2>
            <p className="muted small">The LinkedIn agent writes only from what you tell it about your product. The profile lives on the Reddit page for now.</p>
          </div>
          <Link className="button" href="/reddit">
            Fill in the profile
          </Link>
        </section>
      ) : (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>Write new posts</h2>
              <span className="muted small">
                Written for {d.source.product.name}
                {d.source.articles.length > 0 && ` and ${d.source.articles.length} published ${d.source.articles.length === 1 ? "article" : "articles"}`} · {left} of{" "}
                {linkedinDailyDrafts} drafts left today
              </span>
            </div>
          </div>
          <form action={startLinkedInBatch} className="li-form">
            <label className="li-about">
              <span className="small muted">What should the posts be about? (optional)</span>
              <input name="topic" maxLength={200} placeholder="Leave empty to let the agent choose" />
            </label>
            <div className="li-row">
              <fieldset className="li-field">
                <legend className="small muted">Tone</legend>
                <div className="choice">
                  {TONES.map((t) => (
                    <label key={t}>
                      <input type="radio" name="tone" value={t} defaultChecked={t === "thought_leader"} />
                      <span>{TONE_LABELS[t]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="li-field">
                <legend className="small muted">How many</legend>
                <div className="choice">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <label key={n}>
                      <input type="radio" name="count" value={n} defaultChecked={n === 3} />
                      <span>{n}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <button disabled={working || left === 0}>{working ? "Writing…" : "Write posts"}</button>
            </div>
          </form>
        </section>
      )}

      {working && d.latest && (
        <section className="card">
          <strong>
            Writing posts: {d.latest.written} of {d.latest.wanted}
          </strong>
          <p className="muted small">Each post is written on its own. The page updates as they arrive.</p>
          <div className="progress">
            <span style={{ width: `${Math.round((d.latest.written / d.latest.wanted) * 100)}%` }} />
          </div>
        </section>
      )}
      {d.latest?.status === "failed" && (
        <p className="card warn">
          The last request for posts {ago(d.latest.created_at)} did not finish: {d.latest.error ?? "something went wrong"}
        </p>
      )}
      {d.latest?.status === "completed" && d.latest.written < d.latest.wanted && params.batch === d.latest.id && (
        <p className="card warn">
          {d.latest.written} of {d.latest.wanted} posts were written.{" "}
          {d.latest.stopped_early === "budget_exceeded" ? "The budget for one request ran out." : "The others did not come back in a usable shape."}
        </p>
      )}

      {direct && (
        <section className="card cta li-connect">
          {d.connection ? (
            <>
              <div>
                <strong>
                  <span className={`dot ${d.connection.expired ? "off" : "on"}`} />{" "}
                  {d.connection.expired ? "LinkedIn connection has run out" : `Posting as ${d.connection.memberName}${practice ? " (not a real LinkedIn account)" : ""}`}
                </strong>
                <p className="muted small">
                  {d.connection.expired
                    ? "LinkedIn connections last 60 days. Connect again to post from here."
                    : `Approved posts can go straight to this LinkedIn profile. LinkedIn asks you to connect again after ${day(d.connection.expiresAt)}.`}
                </p>
              </div>
              <div className="row">
                {d.connection.expired && (
                  <a className="button" href="/connect/linkedin">
                    Connect again
                  </a>
                )}
                <form action={disconnectLinkedIn}>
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
      )}

      <nav className="tabs" aria-label="Posts">
        {TABS.map((t) => (
          <Link key={t.status} href={t.status === "draft" ? "/linkedin" : `/linkedin?show=${t.status}`} className={`tab${t.status === show ? " active" : ""}`}>
            {t.label} <span className="count">{count(t.status)}</span>
          </Link>
        ))}
      </nav>

      {d.posts.length === 0 ? (
        <p className="card empty">{tab.empty}</p>
      ) : (
        <ul className="posts">
          {d.posts.map((p) => {
            const set = (status: PostStatus) => setLinkedInPostStatus.bind(null, p.id, status, back);
            const editable = p.status === "draft" || p.status === "approved";
            return (
              <li key={p.id} className={`card post ${p.status}`}>
                <div className="post-head">
                  <strong>{p.angle}</strong>
                  <div className="post-chips">
                    <span className="chip">{isTone(p.tone) ? TONE_LABELS[p.tone] : p.tone}</span>
                    {p.edited && <span className="chip sub">Edited by you</span>}
                    {p.status === "posted" && (
                      <span className="chip">{p.posted_via === "practice" ? "Practice post, not on LinkedIn" : p.posted_via === "api" ? "Posted by Markie" : "Posted by hand"}</span>
                    )}
                    <span className="muted small">{ago(p.decided_at ?? p.created_at)}</span>
                  </div>
                </div>

                {(p.status === "unconfirmed" || (p.status === "posting" && !p.in_flight)) && (
                  <p className="post-alert">
                    {p.posted_via === "practice" && "Practice: "}Markie could not tell whether this reached LinkedIn{p.publish_error ? ` (${p.publish_error})` : ""}. It will not be sent again.{" "}
                    <a href={ACTIVITY} target="_blank" rel="noopener noreferrer">
                      Check your LinkedIn activity
                    </a>
                    , then say which it was.
                  </p>
                )}
                {p.status === "approved" && p.publish_error && <p className="post-alert">LinkedIn refused this post, so nothing was posted: {p.publish_error}</p>}
                {p.checks.length > 0 && p.status !== "posted" && (
                  <ul className="post-checks">
                    {p.checks.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                )}

                {editable ? (
                  // Keyed by its text, so a rewrite or a saved edit starts it afresh.
                  <PostEditor key={p.body} body={p.body} max={MAX_POST_CHARS} save={saveLinkedInPost.bind(null, p.id, back)} />
                ) : (
                  <p className="post-body">{p.body}</p>
                )}

                <div className="thread-actions post-actions">
                  {p.status === "draft" && (
                    <>
                      <form action={set("approved")}>
                        <button>Approve</button>
                      </form>
                      <details className="replied">
                        <summary className="mini">Rewrite{p.rewrites > 0 ? ` (${MAX_REWRITES - p.rewrites} left)` : ""}</summary>
                        <div className="replied-form">
                          {TONES.map((t) => (
                            <form key={t} action={rewriteLinkedInPost.bind(null, p.id, t, back)}>
                              <button className="mini" disabled={p.rewrites >= MAX_REWRITES}>
                                {TONE_LABELS[t]}
                              </button>
                            </form>
                          ))}
                          <span className="muted small">Replaces the text above, including your edits.</span>
                        </div>
                      </details>
                      <form action={set("dismissed")}>
                        <button className="mini quiet">Dismiss</button>
                      </form>
                    </>
                  )}
                  {p.status === "posting" && (p.in_flight ? <span className="muted small">Posting to LinkedIn…</span> : <Settle set={set} />)}
                  {p.status === "unconfirmed" && <Settle set={set} />}
                  {p.status === "approved" && (
                    <>
                      {canPost && (
                        <details className="replied">
                          <summary className="mini primary">Post to LinkedIn</summary>
                          <form action={publishLinkedInPost.bind(null, p.id, back)} className="replied-form">
                            {practice ? (
                              <label>
                                Practice: what should LinkedIn do?
                                <select name="simulate" defaultValue="success">
                                  <option value="success">Accept the post</option>
                                  <option value="refused">Refuse the post</option>
                                  <option value="no-answer">Not answer</option>
                                </select>
                              </label>
                            ) : (
                              <span className="small">
                                This posts the text above publicly on LinkedIn as <strong>{d.connection!.memberName}</strong>, right away.
                              </span>
                            )}
                            <button>{practice ? "Post (practice)" : "Post now"}</button>
                          </form>
                        </details>
                      )}
                      <CopyAndOpen body={p.body} quiet={canPost} />
                      <details className="replied">
                        <summary className="mini">Mark posted</summary>
                        <form action={set("posted")} className="replied-form">
                          <label>
                            Link to the post (optional)
                            <input name="postLink" type="url" placeholder="https://www.linkedin.com/posts/…" />
                          </label>
                          <button className="mini">Save</button>
                        </form>
                      </details>
                      <form action={set("draft")}>
                        <button className="mini quiet">Back to drafts</button>
                      </form>
                    </>
                  )}
                  {p.status === "posted" && (
                    <>
                      {p.post_url && (
                        <a className="button secondary" href={p.post_url} target="_blank" rel="noopener noreferrer">
                          View on LinkedIn
                        </a>
                      )}
                      <form action={set("approved")}>
                        <button className="mini quiet">Not posted after all</button>
                      </form>
                    </>
                  )}
                  {p.status === "dismissed" && (
                    <form action={set("draft")}>
                      <button className="mini">Restore</button>
                    </form>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** For a post whose outcome on LinkedIn is not known: a person says which it was. */
function Settle({ set }: { set: (status: PostStatus) => (formData: FormData) => Promise<void> }) {
  return (
    <>
      <form action={set("posted")}>
        <button className="mini">It was posted</button>
      </form>
      <form action={set("approved")}>
        <button className="mini">It was not posted</button>
      </form>
    </>
  );
}
