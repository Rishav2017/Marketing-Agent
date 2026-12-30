import Link from "next/link";
import { notFound } from "next/navigation";
import { issue } from "@/src/audit/issues";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { loadFindingForArticle, suggestArticle } from "@/src/handoffs/audit-to-article";
import { startArticleFromFinding } from "@/app/actions";
import { DuplicateArticleWarning, PageHeader } from "@/app/ui";

export const metadata = { title: "New article" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

/** Confirm step of the audit -> article handoff: a suggested topic and keyword the person can edit. */
export default async function NewArticleFromFinding({
  searchParams,
}: {
  searchParams: Promise<{ finding?: string; error?: string; duplicate?: string; topic?: string; keyword?: string; competitors?: string }>;
}) {
  const { finding: findingId, error, duplicate, topic, keyword, competitors } = await searchParams;
  const again = duplicate && UUID.test(duplicate) ? duplicate : null;
  if (!findingId || !UUID.test(findingId)) notFound();
  const { orgId } = await requireSession();

  // RLS: a finding from another org is simply not found.
  const finding = await getDeps().db.withOrg(orgId, (tx) => loadFindingForArticle(tx, findingId));
  if (!finding) notFound();
  const suggestion = suggestArticle(finding);
  const meta = issue(finding.issueCode);

  return (
    <>
      <PageHeader
        crumbs={[
          { label: "SEO agent", href: "/" },
          { label: "Site audits", href: "/audits" },
          { label: finding.domain, href: `/audits/${finding.auditId}` },
          { label: "New article" },
        ]}
        title="Write an article on this topic"
        sub="Started from a site audit finding"
      />

      <section className="card">
        <h2>The finding</h2>
        <p>
          <strong>{meta?.title ?? finding.issueCode}</strong>
          {finding.detail && <span className="muted"> · {finding.detail}</span>}
        </p>
        <p className="urls">{finding.url}</p>
        <p className="muted small">
          This starts a new, separate article on the page&apos;s topic. It does not change the page itself, so the
          finding will stay in the audit until the page gets more content.
        </p>
      </section>

      <section className="card">
        <h2>Topic and keyword</h2>
        <p className="muted small">
          {suggestion.topic
            ? "Suggested from the page's title. Edit them if they are not what you want to rank for."
            : "The page gave no usable title, so fill these in."}{" "}
          The agent then researches, drafts and checks the article, and asks for your approval before publishing.
        </p>
        {error && <p className="error">Check the topic, keyword and competitor URLs (at most 3).</p>}
        <form action={startArticleFromFinding.bind(null, findingId)} className="stack">
          {again && <DuplicateArticleWarning runId={again} />}
          <label>
            Topic
            <input name="topic" required minLength={3} maxLength={200} defaultValue={again ? topic : suggestion.topic} />
          </label>
          <label>
            Target keyword
            <input name="keyword" required minLength={2} maxLength={100} defaultValue={again ? keyword : suggestion.keyword} />
          </label>
          <label>
            Competitor URLs <span className="muted">(optional, up to 3)</span>
            <textarea name="competitors" rows={2} placeholder="One per line" defaultValue={again ? competitors : undefined} />
          </label>
          <div className="inline-form">
            <button type="submit">{again ? "Start anyway" : "Start article"}</button>
            <Link className="button secondary" href={`/audits/${finding.auditId}`}>
              Cancel
            </Link>
          </div>
        </form>
      </section>
    </>
  );
}
