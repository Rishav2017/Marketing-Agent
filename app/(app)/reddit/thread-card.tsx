import { setRedditThreadStatus } from "@/app/actions";
import { withoutCommunity } from "@/src/reddit/text";
import { ago } from "@/app/ui";
import type { DimensionScore } from "@/src/reddit/scoring";
import type { ThreadStatus } from "@/src/reddit/status";

export type ThreadRow = {
  id: string;
  url: string;
  subreddit: string | null;
  title: string;
  snippet: string;
  google_position: number | null;
  posted_at: Date | null;
  rated: boolean;
  score: number | null;
  is_opportunity: boolean | null;
  intent_type: string | null;
  intent_level: string | null;
  reason: string | null;
  breakdown: DimensionScore[] | null;
  status: ThreadStatus;
  status_at: Date | null;
  reply_url: string | null;
};

/** The columns every thread list selects, for `reddit_threads t`. */
export const THREAD_COLUMNS = `t.id, t.url, t.subreddit, t.title, t.snippet, t.google_position, t.posted_at,
  (t.assessment is not null) as rated, t.score, t.is_opportunity, t.intent_type, t.intent_level, t.reason, t.breakdown,
  t.status, t.status_at, t.reply_url`;

export const STRONG = 60;
export const FAIR = 40;

export type Tier = "strong" | "fair" | "weak" | "off" | "unrated";

/** Strong: worth a reply. Fair: worth a look. Weak: a faint match. Off: not about the product. */
export function tierOf(t: Pick<ThreadRow, "rated" | "score" | "is_opportunity">): Tier {
  if (!t.rated || t.score === null) return "unrated";
  if (!t.is_opportunity) return "off";
  return t.score >= STRONG ? "strong" : t.score >= FAIR ? "fair" : "weak";
}

const TIER_LABEL: Record<Tier, string> = { strong: "strong", fair: "fair", weak: "weak", off: "off topic", unrated: "not rated" };
const LABELS: Record<string, string> = {
  buyer_intent: "Buyer intent",
  product_relevance: "Product relevance",
  problem_alignment: "Problem fit",
  search_visibility: "Google visibility",
  audience_fit: "Audience fit",
  recency: "Recency",
};
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ");

/** The buttons that change what a person decided about a thread. `back` is the page to return to. */
function StatusActions({ thread: t, back }: { thread: ThreadRow; back: string }) {
  const set = (status: ThreadStatus) => setRedditThreadStatus.bind(null, t.id, status, back);
  const open = t.status === "new" || t.status === "saved";
  return (
    <div className="thread-actions">
      {t.status === "new" && (
        <form action={set("saved")}>
          <button className="mini">Save</button>
        </form>
      )}
      {open && (
        <details className="replied">
          <summary className="mini">Mark replied</summary>
          <form action={set("replied")} className="replied-form">
            <label>
              Link to your comment <span className="muted">(optional)</span>
              <input name="replyLink" type="url" placeholder="https://www.reddit.com/r/…/comments/…" maxLength={2000} />
            </label>
            <button className="mini">Mark replied</button>
          </form>
        </details>
      )}
      {open && (
        <form action={set("dismissed")}>
          <button className="mini quiet">Dismiss</button>
        </form>
      )}
      {!open || t.status === "saved" ? (
        <form action={set("new")}>
          <button className="mini quiet">{t.status === "saved" ? "Unsave" : t.status === "replied" ? "Reopen" : "Restore"}</button>
        </form>
      ) : null}
    </div>
  );
}

export function ThreadCard({ thread: t, back = "/reddit" }: { thread: ThreadRow; back?: string }) {
  const tier = tierOf(t);
  return (
    <article className={`thread ${tier}${t.status === "dismissed" ? " dismissed" : ""}`}>
      <div className={`score ${tier}`} title={`Opportunity score, out of 100: ${TIER_LABEL[tier]}`}>
        {tier === "unrated" ? "–" : t.score}
        <small>{TIER_LABEL[tier]}</small>
      </div>
      <div className="thread-body">
        <a className="thread-title" href={t.url} target="_blank" rel="noreferrer noopener">
          {withoutCommunity(t.title)}
        </a>
        <div className="chips">
          {t.status === "saved" && <span className="chip status saved">Saved</span>}
          {t.status === "replied" && <span className="chip status replied">Replied{t.status_at ? ` ${ago(t.status_at)}` : ""}</span>}
          {t.status === "dismissed" && <span className="chip status">Dismissed</span>}
          <span className="chip sub">{t.subreddit ? `r/${t.subreddit}` : "Reddit"}</span>
          {t.intent_level && tier !== "off" && <span className={`chip ${t.intent_level}`}>{t.intent_level} intent</span>}
          {t.intent_type && <span className="chip">{sentence(t.intent_type)}</span>}
          {t.posted_at && <span className="chip">Posted {ago(t.posted_at)}</span>}
          {t.google_position && <span className="chip">Google #{t.google_position}</span>}
        </div>
        {t.reason && <p className="thread-reason">{t.reason}</p>}
        {t.snippet && <p className="thread-snippet">{t.snippet}</p>}
        {!t.rated && <p className="thread-reason muted">Not rated in this scan. Run another scan to rate more threads.</p>}
        <div className="thread-foot">
          <a href={t.url} target="_blank" rel="noreferrer noopener">
            Open on Reddit ↗
          </a>
          {t.reply_url && (
            <a href={t.reply_url} target="_blank" rel="noreferrer noopener">
              Your reply ↗
            </a>
          )}
          {t.breakdown && tier !== "off" && (
            <details>
              <summary>How the score adds up</summary>
              <div className="bars">
                {t.breakdown.map((b) => (
                  <div className="bar-row" key={b.dimension}>
                    <span>{LABELS[b.dimension] ?? b.dimension}</span>
                    <div className="bar" title={b.rating === null ? "Unknown" : `Rated ${b.rating} of 100`}>
                      <span style={{ width: `${b.rating ?? 0}%` }} />
                    </div>
                    <span className="pts">{b.rating === null ? "unknown" : `${b.contribution} of ${b.weight}`}</span>
                  </div>
                ))}
                <p className="muted small">
                  Bars are the AI&apos;s ratings out of 100. Points are what each adds to the score. An unknown part
                  is left out and the rest is scaled up.
                </p>
              </div>
            </details>
          )}
        </div>
        <StatusActions thread={t} back={back} />
      </div>
    </article>
  );
}
