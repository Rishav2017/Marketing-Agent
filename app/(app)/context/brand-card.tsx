import { saveOrgVoice } from "@/app/actions";
import { ago } from "@/app/ui";
import { listMemory, VERDICT_LABELS, type MemoryEntry, type Verdict } from "@/src/brand/memory";
import { DEFAULT_VOICE, loadVoice, MAX_GUIDE, MAX_LINE, MAX_LINES } from "@/src/brand/voice";
import { getDeps } from "@/src/deps";

const CHANNEL_NAMES: Record<MemoryEntry["channel"], string> = { seo: "Article", linkedin: "LinkedIn", facebook: "Facebook", x: "X" };
const CHIP: Record<Verdict, string> = { worked: "chip high", flopped: "chip bad", mixed: "chip medium", early: "chip" };
const SHOWN = 12;

/** Brand memory: the voice guide the writing agents follow, and what was tried and how it went. */
export async function BrandCard({ orgId, error, done }: { orgId: string; error?: string; done?: string }) {
  const { voice, memory } = await getDeps().db.withOrg(orgId, async (tx) => ({ voice: await loadVoice(tx), memory: await listMemory(tx) }));
  const judged = memory.filter((m) => m.verdict !== "early");
  const shown = [...judged, ...memory.filter((m) => m.verdict === "early")].slice(0, SHOWN);
  return (
    <section className="card brand-card" id="brand">
      <div className="card-head">
        <div>
          <h2>Brand voice {voice && <span className="chip">v{voice.version}</span>}</h2>
          <p className="muted small">
            How your articles, posts and ads should sound. The writing agents follow the newest version, and each article is checked against it before you review it.
          </p>
        </div>
      </div>
      {error === "voice" && (
        <p className="error">
          Write a guide of up to {MAX_GUIDE} characters, with at most {MAX_LINES} lines in each list and {MAX_LINE} characters a line.
        </p>
      )}
      {done === "voice" && voice && <p className="card ok-note">Saved as version {voice.version}. Drafts written from now on follow it.</p>}
      {voice ? (
        <div className="brand-now">
          <p className="brand-guide">{voice.guide}</p>
          {voice.always.length > 0 && (
            <p className="small">
              <strong>Always:</strong> {voice.always.join(" · ")}
            </p>
          )}
          {voice.never.length > 0 && (
            <p className="small">
              <strong>Never:</strong> {voice.never.join(" · ")}
            </p>
          )}
          <p className="muted small">
            Saved {ago(voice.savedAt)} by {voice.savedBy}.
          </p>
        </div>
      ) : (
        <p className="muted">No guide of your own yet. Until you save one, the agents follow Markie&apos;s built-in guide, shown in the form below.</p>
      )}
      <details className="strategy-edit" open={Boolean(error === "voice")}>
        <summary className="button secondary">{voice ? "Change voice guide" : "Write your voice guide"}</summary>
        <form action={saveOrgVoice} className="stack">
          <label>
            Guide
            <textarea name="guide" rows={6} maxLength={MAX_GUIDE} required defaultValue={voice?.guide ?? DEFAULT_VOICE} />
          </label>
          <label>
            Always <span className="muted small">(one per line, optional)</span>
            <textarea name="always" rows={3} defaultValue={voice?.always.join("\n") ?? ""} placeholder={'Speak to the reader as "you"'} />
          </label>
          <label>
            Never <span className="muted small">(one per line, optional)</span>
            <textarea name="never" rows={3} defaultValue={voice?.never.join("\n") ?? ""} placeholder="Exclamation marks" />
          </label>
          <button type="submit">Save as a new version</button>
        </form>
      </details>

      <div className="brand-memory">
        <h3>What you tried</h3>
        <p className="muted small">
          One line per article or post that went out, with a verdict worked out from your outcomes by fixed rules, not by a model. The agents are told what worked and what
          flopped on their channel when they write. It is brought up to date whenever the brain runs or you update outcomes.
        </p>
        {memory.length === 0 ? (
          <p className="muted">Nothing recorded yet. Articles and posts that went out appear here after the brain next runs or you update outcomes.</p>
        ) : (
          <>
            <ul className="brand-list">
              {shown.map((m) => (
                <li key={`${m.artifactType}:${m.artifactId}`}>
                  <span className={CHIP[m.verdict]}>{VERDICT_LABELS[m.verdict]}</span>
                  <span className="brand-what">
                    <strong>{m.subject}</strong>
                    <span className="muted small">
                      {CHANNEL_NAMES[m.channel]} · {m.day}
                      {m.keyword ? ` · ${m.keyword}` : ""} · {m.evidence}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            {memory.length > shown.length && (
              <p className="muted small">
                Showing {shown.length} of {memory.length}, judged ones first.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
