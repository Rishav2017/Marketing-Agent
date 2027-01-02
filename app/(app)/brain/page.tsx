import Link from "next/link";
import { approveBrainProposal, dismissBrainProposal } from "@/app/actions";
import { ago, PageHeader, Stat } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { loadBoard } from "@/src/brain/board";
import { listProposals, MAX_DEPTH, runBrain, weeklySpend, type Proposal } from "@/src/brain/proposals";
import { RULES } from "@/src/brain/rules";
import { capabilities } from "@/src/capabilities";
import { getDeps } from "@/src/deps";

export const metadata = { title: "To Do" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "not-found": "That suggestion is no longer open. It may already have been started or dismissed.",
  budget: "The weekly budget across all agents is used up, so nothing new can be started from here until older spend ages out.",
  "invalid-input": "The details were not valid. Check the topic and keyword, then approve again.",
  refused: "The agent could not start this. The reason is shown on the suggestion.",
  failed: "It could not be started. Try again.",
};
const agent = (id: string) => capabilities.find((c) => c.id === id)?.title ?? id;
const KIND: Record<string, string> = {
  audit_finding: "Audit finding",
  audit_completed: "Site audit",
  article: "Article",
  reddit_opportunity: "Reddit thread",
};
const kind = (k: string) => KIND[k] ?? k.replace(/_/g, " ");

function Suggestion({ p, blocked }: { p: Proposal; blocked: boolean }) {
  const value = (name: string) => (typeof p.input[name] === "string" ? (p.input[name] as string) : "");
  return (
    <article className="card suggestion" id={`s-${p.id}`}>
      <div className="chips">
        <span className="chip sub">Starts: {agent(p.capability)}</span>
        {p.depth > 0 && <span className="chip">Follows earlier brain work</span>}
        {p.tier === 1 && p.status === "proposed" && <span className="chip high">Serves your goal</span>}
        <span className="muted small">{ago(p.createdAt)}</span>
      </div>
      <h3>{p.title}</h3>
      <p>{p.reason}</p>
      {p.priorityReason && <p className="muted small priority-note">{p.priorityReason}</p>}
      {p.evidence.length > 0 && (
        <ul className="evidence">
          {p.evidence.map((e) => (
            <li key={e.id}>
              <span className="chip">{kind(e.kind)}</span> <span className="muted">{e.subject}</span> · {e.summary}
            </li>
          ))}
        </ul>
      )}
      {p.lastError && <p className="error small">{p.lastError}</p>}
      <form action={approveBrainProposal.bind(null, p.id)} className="stack">
        {p.editable.map((f) => (
          <label key={f.name}>
            {f.label}
            {f.fromWeb && <span className="muted"> (a suggestion: check it before you approve)</span>}
            <input name={`edit.${f.name}`} defaultValue={value(f.name)} required maxLength={200} />
          </label>
        ))}
        {p.editable.length === 0 && Array.isArray(p.input.keywords) && (
          <p className="muted small">Searches for: {(p.input.keywords as string[]).join(", ")}</p>
        )}
        <div className="inline-form">
          <button type="submit" disabled={blocked}>
            Approve and start
          </button>
          <button type="submit" className="secondary" formAction={dismissBrainProposal.bind(null, p.id, "/brain")} formNoValidate>
            Dismiss
          </button>
        </div>
      </form>
    </article>
  );
}

export default async function BrainPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { orgId } = await requireSession();
  const { error } = await searchParams;
  const deps = getDeps();
  const freshScans = await deps.threadResearch.available();
  const { proposals, board, spent } = await deps.db.withOrg(orgId, async (tx) => {
    // One pass of the brain: read what the agents report, let the rules propose.
    await runBrain(tx, orgId, capabilities, { now: new Date(), freshScans });
    return { proposals: await listProposals(tx), board: await loadBoard(tx), spent: await weeklySpend(tx) };
  });
  const open = proposals.filter((p) => p.status === "proposed");
  const decided = proposals.filter((p) => p.status === "started" || p.status === "dismissed");
  const budget = deps.brainWeeklyCostUsd;
  const blocked = spent >= budget;
  const byKind = new Map<string, number>();
  for (const r of board) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);

  return (
    <>
      <PageHeader
        crumbs={[{ label: "To Do" }]}
        title="To Do"
        sub="The brain reads what every agent has produced and suggests the next action. Nothing starts until you approve it."
      />
      {error && <p className="card error">{ERRORS[error] ?? "Something went wrong."}</p>}
      {blocked && !error && <p className="card error">{ERRORS.budget}</p>}

      <div className="stats">
        <Stat label="Suggestions" hint="Waiting for your decision" value={open.length} tone={open.length ? "wait" : undefined} />
        <Stat label="Results on the board" hint="What the agents have reported" value={board.length} />
        <Stat
          label="Spent this week"
          hint={`All agents, of a $${budget.toFixed(2)} weekly budget`}
          value={<span className={blocked ? "error" : undefined}>${spent.toFixed(2)}</span>}
        />
      </div>

      <section className="col">
        <h2>Suggestions</h2>
        {open.length === 0 ? (
          <p className="card empty">
            Nothing to suggest right now. Suggestions appear when an audit finds a thin page, a Reddit scan finds a strong
            thread, an article is published, a site has not been audited for 30 days, or you ask the brain for one in chat.
          </p>
        ) : (
          open.map((p) => <Suggestion key={p.id} p={p} blocked={blocked} />)
        )}
      </section>

      {decided.length > 0 && (
        <section className="card">
          <h2>Decided</h2>
          <table>
            <thead>
              <tr>
                <th>Suggestion</th>
                <th>Agent</th>
                <th>Decision</th>
                <th>By</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {decided.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.title}
                    <div className="muted small">{p.evidence[0]?.summary}</div>
                  </td>
                  <td>{agent(p.capability)}</td>
                  <td>{p.status === "started" && p.startedPath ? <Link href={p.startedPath}>Started →</Link> : "Dismissed"}</td>
                  <td className="muted">{p.decidedBy}</td>
                  <td className="muted">{p.decidedAt ? ago(p.decidedAt) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <details className="fold">
          <summary>
            How the brain decides{" "}
            <span className="muted">
              · {RULES.length} rules, {board.length} results on the board
            </span>
          </summary>
          <p className="muted small">
            Each agent reports what it produced to one results board. Fixed rules turn a result into a suggestion for another
            agent; no AI is involved in choosing. A chain stops after {MAX_DEPTH} steps, a dismissed suggestion is not made
            again, and text from the web is only ever offered for you to check, never followed.
          </p>
          <table>
            <thead>
              <tr>
                <th>When the board has</th>
                <th>The brain suggests starting</th>
                <th>On the board now</th>
              </tr>
            </thead>
            <tbody>
              {RULES.map((r) => (
                <tr key={r.id}>
                  <td>{kind(r.reads)}</td>
                  <td>{agent(r.capability)}</td>
                  <td>{byKind.get(r.reads) ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>
    </>
  );
}
