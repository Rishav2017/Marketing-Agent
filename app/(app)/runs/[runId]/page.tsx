import { notFound } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import type { Brief, ChecksReport, Draft, RunReport } from "@/src/schemas";
import { respondToApproval } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { PageHeader, StatusPill } from "@/app/ui";

export const dynamic = "force-dynamic";

const WORKING = ["queued", "researching", "briefing", "drafting", "checking", "publishing"];
const UUID = /^[0-9a-f-]{36}$/i;

export default async function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!UUID.test(runId)) notFound();
  const { orgId } = await requireSession();

  const data = await getDeps().db.withOrg(orgId, async (tx) => {
    const [run] = await tx.query<{ topic: string; keyword: string; status: string; halt_reason: string | null }>(
      `select topic, keyword, status, halt_reason from runs where id = $1`,
      [runId],
    );
    if (!run) return null;
    const artifacts = await tx.query<{ kind: string; content: unknown }>(
      `select kind, content from run_artifacts where run_id = $1`,
      [runId],
    );
    const nodes = await tx.query<{
      node: string;
      status: string;
      model_steps: number;
      cost: number;
      duration_ms: number;
      error: string | null;
    }>(
      `select node, status, model_steps, cost_usd::float8 as cost, duration_ms, error
         from node_runs where run_id = $1 order by created_at`,
      [runId],
    );
    const [approval] = await tx.query<{ status: string; decided_by: string | null; comment: string | null }>(
      `select status, decided_by, comment from approvals where run_id = $1`,
      [runId],
    );
    const [publication] = await tx.query<{ url: string }>(`select url from publications where run_id = $1`, [runId]);
    return { run, artifacts, nodes, approval, publication };
  });
  if (!data) notFound();

  const { run, nodes, approval, publication } = data;
  const artifact = <T,>(kind: string) => data.artifacts.find((a) => a.kind === kind)?.content as T | undefined;
  const brief = artifact<Brief>("brief");
  const draft = artifact<Draft>("draft");
  const checks = artifact<ChecksReport>("checks");
  const report = artifact<RunReport>("report");

  return (
    <>
      <AutoRefresh active={WORKING.includes(run.status)} />
      <PageHeader
        crumbs={[{ label: "SEO agent", href: "/" }, { label: "Articles", href: "/articles" }, { label: run.topic }]}
        title={run.topic}
        status={<StatusPill status={run.status} />}
        sub={
          <>
            Keyword: {run.keyword}
            {run.halt_reason && ` · Stopped: ${run.halt_reason.replaceAll("_", " ")}`}
          </>
        }
      />

      {publication && (
        <p className="ok">
          Published: <a href={publication.url}>{publication.url}</a>
        </p>
      )}

      {approval?.status === "pending" && (
        <section className="card highlight">
          <h2>Approval needed</h2>
          <p>
            {checks?.passed
              ? "All automated checks passed."
              : "Some automated checks failed (see below). You can still approve."}{" "}
            Approving publishes the draft to the CMS.
          </p>
          <form className="stack">
            <label>
              Comment <span className="muted">(optional)</span>
              <input name="comment" maxLength={2000} />
            </label>
            <div className="row start">
              <button formAction={respondToApproval.bind(null, runId, true)}>Approve and publish</button>
              <button formAction={respondToApproval.bind(null, runId, false)} className="secondary">
                Reject
              </button>
            </div>
          </form>
        </section>
      )}
      {approval && approval.status !== "pending" && (
        <p className="muted">
          {approval.status === "approved" ? "Approved" : "Rejected"} by {approval.decided_by}
          {approval.comment ? `: ${approval.comment}` : ""}
        </p>
      )}

      <section className="card">
        <h2>Pipeline</h2>
        <table>
          <thead>
            <tr>
              <th>Node</th>
              <th>Result</th>
              <th>Model calls</th>
              <th>Cost</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {nodes.map((n, i) => (
              <tr key={i}>
                <td>{n.node}</td>
                <td>
                  {n.status}
                  {n.error ? ` (${n.error})` : ""}
                </td>
                <td>{n.model_steps}</td>
                <td>${n.cost.toFixed(4)}</td>
                <td>{(n.duration_ms / 1000).toFixed(1)}s</td>
              </tr>
            ))}
          </tbody>
        </table>
        {report && (
          <p className="muted">
            Total: {report.modelSteps} model calls, ${report.costUsd.toFixed(4)}
          </p>
        )}
      </section>

      {checks && (
        <section className="card">
          <h2>Automated checks: {checks.passed ? "passed" : "failed"}</h2>
          <ul className="checks">
            {checks.checks.map((c) => (
              <li key={c.id} className={c.passed ? "ok" : "error"}>
                {c.passed ? "✓" : "✗"} {c.label}
                {c.detail && <span className="muted"> · {c.detail}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {brief && (
        <section className="card">
          <h2>Brief</h2>
          <p>
            <strong>{brief.workingTitle}</strong> · {brief.targetWordCount} words · {brief.searchIntent}
          </p>
          <p>{brief.angle}</p>
          <ol>
            {brief.outline.map((s, i) => (
              <li key={i}>
                {s.heading}
                <span className="muted"> · {s.points.join(", ")}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {draft && (
        <section className="card">
          <h2>Draft</h2>
          <p>
            <strong>{draft.title}</strong>
            <br />
            <span className="muted">
              /{draft.slug} · {draft.metaDescription}
            </span>
          </p>
          <pre className="draft">{draft.bodyMarkdown}</pre>
        </section>
      )}
    </>
  );
}
