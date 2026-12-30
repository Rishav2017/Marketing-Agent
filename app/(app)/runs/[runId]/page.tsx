import Link from "next/link";
import { notFound } from "next/navigation";
import { issue } from "@/src/audit/issues";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import type { Brief, ChecksReport, ClaimCheckReport, Draft, ResearchPayload, RunReport, RunSource } from "@/src/schemas";
import { respondToApproval } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { Markdown } from "@/app/markdown";
import { PageHeader, StatusPill } from "@/app/ui";

export const metadata = { title: "Article" };
export const dynamic = "force-dynamic";

const WORKING = ["queued", "researching", "briefing", "drafting", "checking", "publishing"];
const UUID = /^[0-9a-f-]{36}$/i;

export default async function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!UUID.test(runId)) notFound();
  const { orgId } = await requireSession();

  const data = await getDeps().db.withOrg(orgId, async (tx) => {
    const [run] = await tx.query<{
      topic: string;
      keyword: string;
      status: string;
      halt_reason: string | null;
      source: RunSource | null;
    }>(
      `select topic, keyword, status, halt_reason, source from runs where id = $1`,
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
  const claimCheck = artifact<ClaimCheckReport>("claim_check");
  // Runs from before grounding existed have a research artifact without facts.
  const facts = artifact<Partial<ResearchPayload>>("research")?.facts ?? [];
  const factById = new Map(facts.map((f) => [f.id, f]));
  const claims = (draft?.blocks ?? []).flatMap((b) => b.claims);
  const haltDetail = nodes.find((n) => n.status === "halted")?.error;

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

      {run.source?.kind === "audit_finding" && (
        <p className="muted">
          Started from a <Link href={`/audits/${run.source.auditId}`}>site audit</Link> finding:{" "}
          {issue(run.source.issueCode)?.title ?? run.source.issueCode} on {run.source.url}
        </p>
      )}

      {publication && (
        <p className="ok">
          Published: <a href={publication.url}>{publication.url}</a>
        </p>
      )}

      {run.status === "needs_human" && claimCheck && (
        <section className="card highlight">
          <h2>This draft could not be grounded in the research</h2>
          <p>
            After {claimCheck.attempt - 1} revisions it still makes {claimCheck.failures.length}{" "}
            {claimCheck.failures.length === 1 ? "statement" : "statements"} that the research does not support. It was
            not sent for approval and cannot be published.
          </p>
          <ul className="failures">
            {claimCheck.failures.map((f, i) => (
              <li key={i}>
                <strong>{f.where}:</strong> “{f.text}”
                <br />
                <span className="muted">{f.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {run.status === "halted" && haltDetail && (
        <section className="card highlight">
          <h2>The run stopped before drafting</h2>
          <p>{haltDetail.replaceAll("_", " ")}.</p>
        </section>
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
              <li key={c.id} className={c.passed ? "ok" : c.blocking === false ? "warn" : "error"}>
                {c.passed ? "✓" : c.blocking === false ? "!" : "✗"} {c.label}
                {c.blocking === false && <span className="muted"> (advisory)</span>}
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

      {draft?.blocks && (
        <section className="card">
          <h2>
            Claims and sources{" "}
            {claimCheck && (
              <span className={`pill ${claimCheck.passed ? "good" : "bad"}`}>
                {claimCheck.passed ? "all grounded" : "not grounded"}
              </span>
            )}
          </h2>
          <p className="muted small">
            Every checkable statement in the draft and the research it rests on. {facts.length} facts were collected;
            sources are shown here only, not in the published article.
          </p>
          {claims.length === 0 ? (
            <p className="muted">This draft makes no factual claims; it is advice only.</p>
          ) : (
            <ul className="claims">
              {claims.map((c, i) => (
                <li key={i}>
                  <p>“{c.text}”</p>
                  {c.factIds.map((id) => {
                    const f = factById.get(id);
                    return (
                      <p className="muted small" key={id}>
                        <strong>{id}</strong>{" "}
                        {f ? (
                          <>
                            {f.sourceUrl ? (
                              <a href={f.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">
                                {new URL(f.sourceUrl).hostname}
                              </a>
                            ) : (
                              f.sourceType?.replaceAll("_", " ")
                            )}
                            : “{f.evidence}”
                          </>
                        ) : (
                          <span className="error">no such fact</span>
                        )}
                      </p>
                    );
                  })}
                </li>
              ))}
            </ul>
          )}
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
          <Markdown>{draft.bodyMarkdown}</Markdown>
        </section>
      )}
    </>
  );
}
