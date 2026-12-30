import Link from "next/link";
import { rewriteLinkedInPost, saveLinkedInPost, setLinkedInPostStatus, startLinkedInBatch } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { isTone, MAX_POST_CHARS, TONE_LABELS, TONES } from "@/src/linkedin/draft";
import { draftsToday, isPostStatus, loadSource, MAX_REWRITES, POST_COLUMNS, type PostRow, type PostStatus } from "@/src/linkedin/run";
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
};
const DONE: Record<string, string> = {
  saved: "Your edits are saved.",
  rewritten: "Rewritten. Check it reads the way you want.",
  approved: "Approved. It is under Approved, ready to post.",
  posted: "Marked as posted.",
  dismissed: "Dismissed.",
  draft: "Moved back to drafts.",
};

type Batch = { id: string; status: string; wanted: number; written: number; topic: string | null; stopped_early: string | null; error: string | null; created_at: Date };

export default async function LinkedInPage({ searchParams }: { searchParams: Promise<{ show?: string; error?: string; done?: string; batch?: string }> }) {
  const { orgId } = await requireSession();
  const params = await searchParams;
  const show: PostStatus = isPostStatus(params.show) ? params.show : "draft";
  const { linkedinDailyDrafts } = getDeps();

  const d = await getDeps().db.withOrg(orgId, async (tx) => ({
    source: await loadSource(tx),
    used: await draftsToday(tx),
    latest: (
      await tx.query<Batch>(
        `select b.id, b.status, b.wanted, b.topic, b.stopped_early, b.error, b.created_at,
                (select count(*) from linkedin_posts p where p.batch_id = b.id)::int as written
           from linkedin_batches b order by b.created_at desc limit 1`,
      )
    )[0],
    counts: await tx.query<{ status: string; n: number }>(`select status, count(*)::int as n from linkedin_posts group by 1`),
    posts: await tx.query<PostRow>(
      `select ${POST_COLUMNS} from linkedin_posts where status = $1 order by coalesce(decided_at, created_at) desc, position limit 50`,
      [show],
    ),
  }));

  const working = d.latest?.status === "queued" || d.latest?.status === "drafting";
  const left = Math.max(0, linkedinDailyDrafts - d.used);
  const back = show === "draft" ? "/linkedin" : `/linkedin?show=${show}`;
  const count = (status: string) => d.counts.find((c) => c.status === status)?.n ?? 0;
  const tab = TABS.find((t) => t.status === show)!;

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "LinkedIn" }]}
        title="LinkedIn"
        sub="Posts drafted from your product profile and published articles. You edit, approve and post them; Markie posts nothing."
      />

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
                    <span className="muted small">{ago(p.decided_at ?? p.created_at)}</span>
                  </div>
                </div>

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
                  {p.status === "approved" && (
                    <>
                      <CopyAndOpen body={p.body} />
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
