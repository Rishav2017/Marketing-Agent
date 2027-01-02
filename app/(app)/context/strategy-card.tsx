import { saveOrgStrategy } from "@/app/actions";
import { ago } from "@/app/ui";
import { strategyBoost } from "@/src/brain/strategy";
import { getDeps } from "@/src/deps";
import { CHANNEL_LABELS, CHANNELS, GOALS, loadStrategy, type Goal } from "@/src/strategy/strategy";

const ERRORS: Record<string, string> = {
  split: "The channel shares must be whole numbers from 0 to 100 that add up to 100.",
  strategy: "Check the goal and keep each field within its length.",
};
/** Shown before any strategy is saved: an even starting point that adds up to 100. */
const EVEN = { seo: 30, reddit: 20, linkedin: 20, facebook: 10, x: 10, ads: 10 };

/** The organisation's strategy: what it is, what it changes, and the form that saves a new version. */
export async function StrategyCard({ orgId, error, done }: { orgId: string; error?: string; done?: string }) {
  const s = await getDeps().db.withOrg(orgId, (tx) => loadStrategy(tx));
  const split = s?.split ?? EVEN;
  return (
    <section className="card strategy" id="strategy">
      <div className="card-head">
        <div>
          <h2>Strategy {s && <span className="chip">v{s.version}</span>}</h2>
          <p className="muted small">
            Guides the brain: suggestions that serve the goal are listed first, channels with a larger share move up, and a channel at 0% gets no suggestions. It starts nothing
            and limits no spending; you still approve every piece of work.
          </p>
        </div>
      </div>
      {error && ERRORS[error] && <p className="error">{ERRORS[error]}</p>}
      {done === "strategy" && s && <p className="card ok-note">Saved as version {s.version}. Open suggestions are reordered the next time the brain runs.</p>}
      {s ? (
        <div className="strategy-now">
          <p>
            <strong>{GOALS[s.goal]}</strong>
            {s.target && <span className="muted"> · {s.target}</span>}
          </p>
          <ul className="strategy-split">
            {CHANNELS.map((c) => (
              <li key={c} className={split[c] === 0 ? "off" : undefined}>
                <span>{CHANNEL_LABELS[c]}</span>
                <span className="bar">
                  <span style={{ width: `${split[c]}%` }} />
                </span>
                <span className="muted small">
                  {split[c]}%{split[c] === 0 ? " · no suggestions" : strategyBoost(split[c]) > 0 ? ` · moves up (+${strategyBoost(split[c])})` : ""}
                </span>
              </li>
            ))}
          </ul>
          {(s.audienceRole || s.audienceCompany || s.audienceProblem || s.positioning) && (
            <p className="muted small">
              {[s.audienceRole, s.audienceCompany, s.audienceProblem].filter(Boolean).join(" · ")}
              {s.positioning && <> — {s.positioning}</>}
            </p>
          )}
          <p className="muted small">
            Saved {ago(s.savedAt)} by {s.savedBy}. The writing agents read who you sell to from here; posts also read your positioning.
          </p>
        </div>
      ) : (
        <p className="muted">No strategy yet. Until you save one, suggestions are ordered as before.</p>
      )}
      <details className="strategy-edit" open={!s || Boolean(error)}>
        <summary className="button secondary">{s ? "Change strategy" : "Set strategy"}</summary>
        <form action={saveOrgStrategy} className="stack">
          <label>
            Goal
            <select name="goal" defaultValue={s?.goal ?? "search_traffic"} required>
              {(Object.keys(GOALS) as Goal[]).map((g) => (
                <option key={g} value={g}>
                  {GOALS[g]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Target, in your words <span className="muted small">(optional)</span>
            <input name="target" maxLength={200} defaultValue={s?.target ?? ""} placeholder="1,000 visitors a month from search by June" />
          </label>
          <fieldset className="strategy-shares">
            <legend>Share of effort per channel (must add up to 100)</legend>
            {CHANNELS.map((c) => (
              <label key={c}>
                {CHANNEL_LABELS[c]}
                <input name={`split_${c}`} type="number" min={0} max={100} step={1} required defaultValue={split[c]} />
              </label>
            ))}
          </fieldset>
          <label>
            Who you sell to: role
            <input name="audienceRole" maxLength={300} defaultValue={s?.audienceRole ?? ""} placeholder="Founders without a technical co-founder" />
          </label>
          <label>
            Kind of company
            <input name="audienceCompany" maxLength={300} defaultValue={s?.audienceCompany ?? ""} placeholder="Startups with fewer than ten people" />
          </label>
          <label>
            Their main problem
            <input name="audienceProblem" maxLength={300} defaultValue={s?.audienceProblem ?? ""} placeholder="Cannot afford an agency to build a first app" />
          </label>
          <label>
            Positioning
            <textarea name="positioning" maxLength={600} rows={3} defaultValue={s?.positioning ?? ""} placeholder="How you differ, in one or two sentences" />
          </label>
          <button type="submit">Save as a new version</button>
        </form>
      </details>
    </section>
  );
}
