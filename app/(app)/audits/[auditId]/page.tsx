import Link from "next/link";
import { notFound } from "next/navigation";
import { issue, THEMES, type Theme } from "@/src/audit/issues";
import type { Severity } from "@/src/audit/schemas";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { ARTICLE_ISSUES, articlesForPages, canRetry, canStartArticle } from "@/src/handoffs/audit-to-article";
import { stopAudit } from "@/app/actions";
import { AutoRefresh } from "@/app/auto-refresh";
import { PageHeader, Stat, StatusPill } from "@/app/ui";

export const metadata = { title: "Site audit" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;
const SEVERITIES: { key: Severity; label: string }[] = [
  { key: "error", label: "Errors" },
  { key: "warning", label: "Warnings" },
  { key: "notice", label: "Notices" },
];
const SHOWN_URLS = 10;

export default async function AuditPage({ params }: { params: Promise<{ auditId: string }> }) {
  const { auditId } = await params;
  if (!UUID.test(auditId)) notFound();
  const { orgId } = await requireSession();

  const data = await getDeps().db.withOrg(orgId, async (tx) => {
    const [audit] = await tx.query<{
      domain: string;
      status: string;
      health_score: number | null;
      theme_scores: Record<string, number> | null;
      pages_crawled: number;
      max_pages: number;
      error: string | null;
    }>(
      `select s.domain, a.status, a.health_score, a.theme_scores, a.pages_crawled, a.max_pages, a.error
         from audits a join sites s on s.id = a.site_id where a.id = $1`,
      [auditId],
    );
    if (!audit) return null;
    const findings = await tx.query<{
      id: string;
      issue_code: string;
      severity: Severity;
      url: string | null;
      detail: string;
    }>(`select id, issue_code, severity, url, detail from audit_findings where audit_id = $1 order by url`, [auditId]);
    // Articles already started from these pages, so a finding shows its article instead of a second button.
    const articles = new Map<string, Awaited<ReturnType<typeof articlesForPages>>>();
    for (const code of ARTICLE_ISSUES) {
      const urls = findings.filter((f) => f.issue_code === code && f.url).map((f) => f.url!);
      articles.set(code, await articlesForPages(tx, code, urls));
    }
    return { audit, findings, articles };
  });
  if (!data) notFound();
  const { audit, findings, articles } = data;

  const byIssue = new Map<string, typeof findings>();
  for (const f of findings) byIssue.set(f.issue_code, [...(byIssue.get(f.issue_code) ?? []), f]);
  const count = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const working = ["queued", "crawling", "analysing"].includes(audit.status);

  return (
    <>
      <AutoRefresh active={working} />
      <PageHeader
        crumbs={[{ label: "SEO agent", href: "/" }, { label: "Site audits", href: "/audits" }, { label: audit.domain }]}
        title={audit.domain}
        status={<StatusPill status={audit.status} />}
        sub={audit.status === "completed" ? `${audit.pages_crawled} URLs crawled` : undefined}
      >
        {working && (
          <form action={stopAudit.bind(null, auditId)}>
            <button className="secondary">Stop crawling</button>
          </form>
        )}
      </PageHeader>

      {working && (
        <p className="card muted">
          {audit.status === "analysing" ? "Running checks…" : `Crawling: ${audit.pages_crawled} of up to ${audit.max_pages} pages so far.`}{" "}
          This page updates on its own.
        </p>
      )}
      {audit.status === "stopped" && (
        <p className="card muted">You stopped this audit after {audit.pages_crawled} pages. No report was produced.</p>
      )}
      {audit.status === "failed" && <p className="error">The audit failed: {audit.error ?? "unknown error"}</p>}

      {audit.status === "completed" && (
        <>
          <div className="stats">
            <Stat label="Site health" hint="Out of 100" value={audit.health_score} />
            {(Object.keys(THEMES) as Theme[]).map((t) => (
              <Stat key={t} label={THEMES[t]} hint="Theme score" value={audit.theme_scores?.[t] ?? "–"} />
            ))}
          </div>
          <div className="stats">
            <Stat label="Errors" hint="Fix these first" value={<span className="error">{count("error")}</span>} />
            <Stat label="Warnings" hint="Worth fixing" value={count("warning")} />
            <Stat label="Notices" hint="For information" value={count("notice")} />
          </div>

          {findings.length === 0 && <p className="card ok">No issues found by the checks in this version.</p>}

          {SEVERITIES.map(({ key, label }) => {
            const codes = [...byIssue.keys()].filter((c) => issue(c)?.severity === key);
            if (codes.length === 0) return null;
            codes.sort((a, b) => byIssue.get(b)!.length - byIssue.get(a)!.length);
            return (
              <section className="card" key={key}>
                <h2>{label}</h2>
                {codes.map((code) => {
                  const meta = issue(code)!;
                  const rows = byIssue.get(code)!;
                  const pages = rows.filter((r) => r.url);
                  return (
                    <details className={`issue ${key}`} key={code}>
                      <summary>
                        <strong>{meta.title}</strong>
                        <span className="muted">
                          {" "}
                          · {pages.length ? `${pages.length} ${pages.length === 1 ? "page" : "pages"}` : "whole site"} ·{" "}
                          {THEMES[meta.theme]}
                        </span>
                      </summary>
                      <p>
                        <strong>Why it matters:</strong> {meta.why}
                      </p>
                      <p>
                        <strong>How to fix:</strong> {meta.fix}
                      </p>
                      {pages.length > 0 && (
                        <ul className="urls">
                          {pages.slice(0, SHOWN_URLS).map((r, i) => {
                            const article = articles.get(code)?.get(r.url!);
                            return (
                              <li key={i}>
                                {r.url}
                                {r.detail && <span className="muted"> · {r.detail}</span>}
                                {article && (
                                  <>
                                    {" · "}
                                    <Link href={`/runs/${article.runId}`}>Article: {article.topic}</Link>{" "}
                                    <StatusPill status={article.status} />
                                  </>
                                )}
                                {canStartArticle(code) && (!article || canRetry(article.status)) && (
                                  <>
                                    {" · "}
                                    <Link href={`/articles/new?finding=${r.id}`}>
                                      {article ? "Try another article" : "Write an article on this topic"}
                                    </Link>
                                  </>
                                )}
                              </li>
                            );
                          })}
                          {pages.length > SHOWN_URLS && <li className="muted">and {pages.length - SHOWN_URLS} more</li>}
                        </ul>
                      )}
                    </details>
                  );
                })}
              </section>
            );
          })}
        </>
      )}
    </>
  );
}
