import Link from "next/link";
import type { ReactNode } from "react";
import { cancelScheduledPost, crossPostSocial, publishSocialPost, rewriteSocialPost, saveSocialPost, scheduleSocialPost, setSocialPostStatus, startSocialBatch } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { ago, PageHeader } from "@/app/ui";
import { getDeps } from "@/src/deps";
import type { Channel, ChannelId } from "@/src/social/channel";
import { draftsToday, isPostStatus, loadSource, MAX_REWRITES, POST_COLUMNS, STALE_POSTING_MINUTES, type PostRow, type PostStatus } from "@/src/social/run";
import { formatWhen, getTimeZone, instantToZoned, loadSchedules, MAX_AHEAD_DAYS } from "@/src/schedule/posts";
import { CopyAndOpen, PostEditor } from "./post-editor";

const TABS: { status: PostStatus; label: string; empty: string }[] = [
  { status: "draft", label: "To review", empty: "No drafts waiting. Write some above." },
  { status: "approved", label: "Approved", empty: "Nothing approved yet. Approve a draft and it waits here until you post it." },
  { status: "posted", label: "Posted", empty: "Nothing marked as posted yet." },
  { status: "dismissed", label: "Dismissed", empty: "Nothing dismissed." },
];

/** What the page says after something went wrong. `N` is the network's name. */
const errors = (channel: Channel): Record<string, string> => {
  const N = channel.name;
  return {
    "invalid-input": "That did not go through. Check the form and try again.",
    "no-profile": `Tell Markie what you sell first: fill in “What to look for” on the Reddit page. The ${N} agent writes from it.`,
    "daily-limit": "You have used today’s drafts. More are available tomorrow.",
    length: `A post must have some text and at most ${channel.maxChars.toLocaleString("en-US")} characters.`,
    "rewrite-limit": `That draft has been rewritten ${MAX_REWRITES} times. Edit it by hand, or dismiss it and write a new one.`,
    "rewrite-failed": "The rewrite did not come back in a usable shape. The draft is unchanged. Try again.",
    budget: "That batch of drafts has used its budget, so it cannot be rewritten again. Edit it by hand.",
    "post-link": `That is not a link to a ${N} post. Leave it empty or paste the post’s link.`,
    "not-configured": `Direct posting is not set up on this Markie yet. Use “Copy and open ${N}”.`,
    "not-connected": `Connect ${N} first.`,
    "post-gone": "That post was already sent, or is no longer approved, so nothing was sent this time.",
    "connect-expired": `Your ${N} connection has run out. Connect again, then post. Nothing was posted.`,
    "connect-denied": `${N} was not connected: the sign-in was cancelled.`,
    "connect-state": `${N} was not connected: the sign-in did not start from this browser. Try again.`,
    "connect-scopes": `${N} was not connected: permission to post was not given.`,
    "connect-failed": `${N} was not connected: ${N} did not complete the sign-in. Try again.`,
    "post-cap": `Today’s limit for posting through Markie is reached. Post it tomorrow, or use “Copy and open ${N}”.`,
    "post-rejected": `${N} refused the post, so nothing was posted. The reason is shown on the post.`,
    "post-limited": `${N}’s own limit for posting is reached, so nothing was posted. Markie sends nothing to ${N} until the time ${N} gave; try again after it.`,
    "post-unconfirmed": `${N} did not answer, so Markie cannot tell whether the post went out. Check ${N}, then say which it was on the post below. It will not be sent again.`,
    "post-unconfirmed-looking": `${N} did not answer, so Markie cannot tell whether the post went out. Markie will look for it on ${N} over the next half hour and mark it posted if it is there. It will not be sent again.`,
    "cross-busy": "Drafts are being written there right now. Try again in a moment.",
    "schedule-time": "Pick a date and a time.",
    "schedule-past": "That time has already passed. Pick a later one.",
    "schedule-far": `A post can be scheduled up to ${MAX_AHEAD_DAYS} days ahead.`,
  };
};
const dones = (channel: Channel): Record<string, string> => ({
  saved: "Your edits are saved.",
  rewritten: "Rewritten. Check it reads the way you want.",
  approved: "Approved. It is under Approved, ready to post.",
  posted: "Marked as posted.",
  dismissed: "Dismissed.",
  draft: "Moved back to drafts.",
  connected: `${channel.name} is connected. Approved posts now have a “Post to ${channel.name}” button.`,
  disconnected: `${channel.name} is disconnected.`,
  published: "Posted.",
  scheduled: "Scheduled. It goes out at that time unless you change or cancel it. It is on the Calendar too.",
  unscheduled: "Taken off the schedule. The post is still approved.",
});

/** What a refusal means for the person, by its kind. The network's own words follow it. */
const REFUSED: Record<string, (N: string) => string> = {
  rate_limited: (N) => `${N}’s own limit for posting was reached, so nothing was posted. Try again later. ${N} said:`,
  duplicate: (N) => `${N} refused this post because the same text was posted before, so nothing was posted. Change the text to post it. ${N} said:`,
  not_permitted: (N) => `${N} does not allow this account or app to post, so nothing was posted. ${N} said:`,
  sign_in: (N) => `${N} no longer accepts the sign-in, so nothing was posted. Connect again. ${N} said:`,
  invalid: (N) => `${N} did not accept the text as it is, so nothing was posted. ${N} said:`,
  unavailable: () => `Nothing was posted:`,
  other: (N) => `${N} refused this post, so nothing was posted:`,
};

type Batch = { id: string; status: string; wanted: number; written: number; topic: string | null; adapt_from: string | null; stopped_early: string | null; error: string | null; created_at: Date };

export type SocialPageParams = { show?: string; error?: string; done?: string; batch?: string };

/**
 * The posts page of one network: ask for drafts, review them, post them. The same for
 * LinkedIn and Facebook; each passes what is its own (its connection card, who posts go out as).
 */
export async function SocialPosts(props: {
  channel: Channel;
  path: string;
  orgId: string;
  params: SocialPageParams;
  dailyDrafts: number;
  /** The line under the page title. */
  sub: string;
  practice: boolean;
  /** The "connect your account" card, or nothing when direct posting is not set up. */
  connection: ReactNode;
  /** The account posts go out as, when one can be posted right now. */
  postingAs: string | null;
  /** Where a person checks whether a post went out. */
  activity: { url: string; label: string };
  /** What "Copy and open" opens. */
  composerUrl: string;
  linkPlaceholder: string;
  /** More messages, or replacements, for this network. */
  copy?: { errors?: Record<string, string>; done?: Record<string, string> };
  /** Offer to have another network's agent write its version of a post. */
  crossPost?: { to: ChannelId; label: string };
}) {
  const { channel, path, orgId, params, dailyDrafts, practice, postingAs, activity, composerUrl, linkPlaceholder, crossPost } = props;
  const N = channel.name;
  const ERRORS = { ...errors(channel), ...props.copy?.errors };
  const DONE = { ...dones(channel), ...props.copy?.done };
  const show: PostStatus = isPostStatus(params.show) ? params.show : "draft";

  const d = await getDeps().db.withOrg(orgId, async (tx) => ({
    source: await loadSource(tx),
    used: await draftsToday(tx, channel),
    latest: (
      await tx.query<Batch>(
        `select b.id, b.status, b.wanted, b.topic, b.adapt_from, b.stopped_early, b.error, b.created_at,
                (select count(*) from ${channel.posts} p where p.batch_id = b.id)::int as written
           from ${channel.batches} b order by b.created_at desc limit 1`,
      )
    )[0],
    counts: await tx.query<{ status: string; n: number }>(`select status, count(*)::int as n from ${channel.posts} group by 1`),
    // A post on its way to the network, or whose outcome is not known, stays with the approved ones.
    posts: await tx.query<PostRow & { in_flight: boolean }>(
      `select ${POST_COLUMNS}, (status = 'posting' and publish_started_at > now() - make_interval(mins => $2)) as in_flight
         from ${channel.posts} where status = any($1::text[]) order by coalesce(decided_at, created_at) desc, position limit 50`,
      [show === "approved" ? ["approved", "posting", "unconfirmed"] : [show], STALE_POSTING_MINUTES],
    ),
  }));

  const { schedules, timeZone, span } = await getDeps().db.withOrg(orgId, async (tx) => ({
    schedules: await loadSchedules(
      tx,
      channel.id,
      d.posts.map((p) => p.id),
    ),
    timeZone: await getTimeZone(tx),
    // The soonest and latest times the date-time field offers.
    span: (await tx.query<{ soon: Date; far: Date }>(`select now() + interval '2 minutes' as soon, now() + make_interval(days => $1::int) as far`, [MAX_AHEAD_DAYS]))[0],
  }));
  const soon = instantToZoned(span.soon, timeZone);
  const far = instantToZoned(span.far, timeZone);

  const working = d.latest?.status === "queued" || d.latest?.status === "drafting";
  const left = Math.max(0, dailyDrafts - d.used);
  const back = show === "draft" ? path : `${path}?show=${show}`;
  const one = (status: string) => d.counts.find((c) => c.status === status)?.n ?? 0;
  const count = (status: string) => (status === "approved" ? one("approved") + one("posting") + one("unconfirmed") : one(status));
  const tab = TABS.find((t) => t.status === show)!;

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader crumbs={[{ label: N }]} title={N} sub={props.sub} />

      {practice && (
        <p className="card practice">
          <strong>Practice mode.</strong> Connecting and posting are simulated. Nothing on this page is sent to {N}.
        </p>
      )}
      {params.error && ERRORS[params.error] && <p className="card warn">{ERRORS[params.error]}</p>}
      {!params.error && params.done && DONE[params.done] && <p className="card ok-note">{DONE[params.done]}</p>}

      {!d.source ? (
        <section className="card cta">
          <div>
            <h2>Start with your product profile</h2>
            <p className="muted small">The {N} agent writes only from what you tell it about your product. The profile lives on the Reddit page for now.</p>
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
                {d.source.articles.length > 0 && ` and ${d.source.articles.length} published ${d.source.articles.length === 1 ? "article" : "articles"}`} · {left} of {dailyDrafts} drafts
                left today
              </span>
            </div>
          </div>
          <form action={startSocialBatch.bind(null, channel.id)} className="li-form">
            <label className="li-about">
              <span className="small muted">What should the posts be about? (optional)</span>
              <input name="topic" maxLength={200} placeholder="Leave empty to let the agent choose" />
            </label>
            <div className="li-row">
              <fieldset className="li-field">
                <legend className="small muted">Tone</legend>
                <div className="choice">
                  {channel.tones.map((t) => (
                    <label key={t}>
                      <input type="radio" name="tone" value={t} defaultChecked={t === channel.defaultTone} />
                      <span>{channel.toneLabels[t]}</span>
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
          <strong>{d.latest.adapt_from ? `Writing a ${N} version of your post` : `Writing posts: ${d.latest.written} of ${d.latest.wanted}`}</strong>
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

      {props.connection}

      <nav className="tabs" aria-label="Posts">
        {TABS.map((t) => (
          <Link key={t.status} href={t.status === "draft" ? path : `${path}?show=${t.status}`} className={`tab${t.status === show ? " active" : ""}`}>
            {t.label} <span className="count">{count(t.status)}</span>
          </Link>
        ))}
      </nav>

      {d.posts.length === 0 ? (
        <p className="card empty">{tab.empty}</p>
      ) : (
        <ul className="posts">
          {d.posts.map((p) => {
            const set = (status: PostStatus) => setSocialPostStatus.bind(null, channel.id, p.id, status, back);
            const editable = p.status === "draft" || p.status === "approved";
            const plan = schedules.get(p.id);
            const waiting = p.status === "approved" && plan?.status === "scheduled" ? plan : null;
            // Another network's agent writes its own version of this post, as a draft there.
            const cross = crossPost && (
              <form action={crossPostSocial.bind(null, channel.id, crossPost.to, p.id, back)}>
                <button className="mini">{crossPost.label}</button>
              </form>
            );
            return (
              <li key={p.id} className={`card post ${p.status}`}>
                <div className="post-head">
                  <strong>{p.angle}</strong>
                  <div className="post-chips">
                    <span className="chip">{channel.toneLabels[p.tone] ?? p.tone}</span>
                    {p.edited && <span className="chip sub">Edited by you</span>}
                    {p.status === "posted" && (
                      <span className="chip">{p.posted_via === "practice" ? `Practice post, not on ${N}` : p.posted_via === "api" ? "Posted by Markie" : "Posted by hand"}</span>
                    )}
                    <span className="muted small">{ago(p.decided_at ?? p.created_at)}</span>
                  </div>
                </div>

                {(p.status === "unconfirmed" || (p.status === "posting" && !p.in_flight)) && (
                  <p className="post-alert">
                    {p.posted_via === "practice" && "Practice: "}Markie could not tell whether this reached {N}{p.publish_error ? ` (${p.publish_error})` : ""}. It will not be sent again.{" "}
                    <a href={activity.url} target="_blank" rel="noopener noreferrer">
                      {activity.label}
                    </a>
                    , then say which it was.
                  </p>
                )}
                {p.status === "unconfirmed" && p.reconcile?.result === "suggested" && p.reconcile.url && /^https:\/\//.test(p.reconcile.url) && (
                  <p className="post-alert">
                    Markie found a post on {N} that looks like this one but is not word for word the same:{" "}
                    <a href={p.reconcile.url} target="_blank" rel="noopener noreferrer">
                      open it
                    </a>
                    . If it is this post, choose “It was posted”.
                  </p>
                )}
                {p.status === "unconfirmed" && p.reconcile?.result === "none" && (
                  <p className="muted small">
                    Markie looked on {N} {p.reconcile.checks === 1 ? "once" : `${p.reconcile.checks} times`}, last {ago(new Date(p.reconcile.checkedAt))}, and did not find it. {N} can be slow to
                    list a new post, so it stays here for you to decide.
                  </p>
                )}
                {waiting && (
                  <p className="post-scheduled">
                    <strong>Scheduled for {formatWhen(waiting.run_at, timeZone)}</strong> ({timeZone}), by {waiting.by_email}. Editing the post takes it off the schedule.
                  </p>
                )}
                {p.status === "approved" && plan && (plan.status === "missed" || plan.status === "unclear") && (
                  <p className="post-alert">
                    Scheduled for {formatWhen(plan.run_at, timeZone)}, {plan.status === "missed" ? "but not posted" : "outcome not known"}: {plan.reason ?? "no reason was recorded."}
                  </p>
                )}
                {p.status === "approved" && p.publish_error && (
                  <p className="post-alert">
                    {REFUSED[p.publish_error_kind ?? "other"]?.(N) ?? REFUSED.other(N)} {p.publish_error}
                  </p>
                )}
                {p.checks.length > 0 && p.status !== "posted" && (
                  <ul className="post-checks">
                    {p.checks.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                )}

                {editable ? (
                  // Keyed by its text, so a rewrite or a saved edit starts it afresh.
                  <PostEditor key={p.body} body={p.body} max={channel.maxChars} counting={channel.id === "x" ? "x" : undefined} save={saveSocialPost.bind(null, channel.id, p.id, back)} />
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
                          {channel.tones.map((t) => (
                            <form key={t} action={rewriteSocialPost.bind(null, channel.id, p.id, t, back)}>
                              <button className="mini" disabled={p.rewrites >= MAX_REWRITES}>
                                {channel.toneLabels[t]}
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
                  {p.status === "posting" && (p.in_flight ? <span className="muted small">Posting to {N}…</span> : <Settle set={set} />)}
                  {p.status === "unconfirmed" && <Settle set={set} />}
                  {p.status === "approved" && (
                    <>
                      {postingAs && (
                        <details className="replied">
                          <summary className="mini primary">Post to {N}</summary>
                          <form action={publishSocialPost.bind(null, channel.id, p.id, back)} className="replied-form">
                            {practice ? (
                              <label>
                                Practice: what should {N} do?
                                <select name="simulate" defaultValue="success">
                                  <option value="success">Accept the post</option>
                                  <option value="refused">Refuse the post</option>
                                  <option value="no-answer">Not answer</option>
                                </select>
                              </label>
                            ) : (
                              <span className="small">
                                This posts the text above publicly on {N} as <strong>{postingAs}</strong>, right away.
                              </span>
                            )}
                            <button>{practice ? "Post (practice)" : "Post now"}</button>
                          </form>
                        </details>
                      )}
                      {postingAs && (
                        <details className="replied">
                          <summary className="mini">{waiting ? "Change time" : "Schedule"}</summary>
                          <form action={scheduleSocialPost.bind(null, channel.id, p.id, back)} className="replied-form">
                            <label>
                              When ({timeZone})
                              <input type="datetime-local" name="when" required min={soon} max={far} defaultValue={waiting ? instantToZoned(waiting.run_at, timeZone) : undefined} />
                            </label>
                            <span className="small">
                              {practice ? "Practice: nothing is sent to " + N + " at that time either." : <>At that time Markie posts the text above publicly on {N} as <strong>{postingAs}</strong>.</>}
                            </span>
                            <button className="mini">{waiting ? "Save time" : "Schedule post"}</button>
                          </form>
                        </details>
                      )}
                      {waiting && (
                        <form action={cancelScheduledPost.bind(null, channel.id, p.id, back)}>
                          <button className="mini quiet">Cancel schedule</button>
                        </form>
                      )}
                      <CopyAndOpen body={p.body} name={N} url={composerUrl} quiet={postingAs !== null} />
                      <details className="replied">
                        <summary className="mini">Mark posted</summary>
                        <form action={set("posted")} className="replied-form">
                          <label>
                            Link to the post (optional)
                            <input name="postLink" type="url" placeholder={linkPlaceholder} />
                          </label>
                          <button className="mini">Save</button>
                        </form>
                      </details>
{cross}
                      <form action={set("draft")}>
                        <button className="mini quiet">Back to drafts</button>
                      </form>
                    </>
                  )}
                  {p.status === "posted" && (
                    <>
                      {p.post_url && (
                        <a className="button secondary" href={p.post_url} target="_blank" rel="noopener noreferrer">
                          View on {N}
                        </a>
                      )}
{cross}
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

/** For a post whose outcome on the network is not known: a person says which it was. */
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
