import type { Tx } from "../db/client";
import type { RunSource } from "../schemas";

/**
 * The first connection between two capabilities: a site-audit finding becomes
 * the starting point of an article run.
 *
 * Only findings a new article can answer are eligible. Most audit findings are
 * fixes to an existing page (a title, a redirect) and are not.
 */
export const ARTICLE_ISSUES: readonly string[] = ["thin-content"];
export const canStartArticle = (issueCode: string) => ARTICLE_ISSUES.includes(issueCode);

export type FindingForArticle = {
  auditId: string;
  issueCode: string;
  url: string;
  detail: string;
  domain: string;
  /** The page's own title as crawled. Third-party-controlled text: data, never instructions. */
  title: string | null;
};

/** Loads an eligible finding under the caller's RLS. Null if it is missing, another org's, or not eligible. */
export async function loadFindingForArticle(tx: Tx, findingId: string): Promise<FindingForArticle | null> {
  const [row] = await tx.query<{
    audit_id: string;
    issue_code: string;
    url: string | null;
    detail: string;
    domain: string;
    title: string | null;
  }>(
    `select f.audit_id, f.issue_code, f.url, f.detail, s.domain, p.data ->> 'title' as title
       from audit_findings f
       join audits a on a.id = f.audit_id
       join sites s on s.id = a.site_id
       left join crawled_pages p on p.audit_id = f.audit_id and p.url = f.url
      where f.id = $1`,
    [findingId],
  );
  if (!row || !row.url || !canStartArticle(row.issue_code)) return null;
  return {
    auditId: row.audit_id,
    issueCode: row.issue_code,
    url: row.url,
    detail: row.detail,
    domain: row.domain,
    title: row.title,
  };
}

/** The source recorded on the run. Built from the database row, never from what a form sent. */
export const sourceOf = (f: FindingForArticle): RunSource => ({
  kind: "audit_finding",
  auditId: f.auditId,
  issueCode: f.issueCode,
  url: f.url,
});

const clean = (s: string) =>
  s
    // Crawled text: drop control characters.
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** "rapidnative.com" -> "rapidnative": the word a site puts in its titles. */
const brandOf = (domain: string) => domain.split(".")[0].replace(/[^a-z0-9]/gi, "").toLowerCase();

/**
 * A starting topic and keyword for the page, for a person to confirm or edit.
 * Plain string work on what the crawl stored: no model call, nothing fetched.
 * Either field can be empty when the page gives nothing usable.
 */
export function suggestArticle(f: Pick<FindingForArticle, "url" | "title" | "domain">): { topic: string; keyword: string } {
  const brand = brandOf(f.domain);
  const isBrand = (part: string) => part.replace(/[^a-z0-9]/gi, "").toLowerCase().includes(brand);

  // "Convert Figma to React Native | RapidNative" -> the part that is not the site's name.
  const parts = clean(f.title ?? "")
    .split(/\s+[|–—·•-]\s+|\s*[|]\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3);
  // Of what is left, the longest part says most: "Blog - Latest Insights on X" -> "Latest Insights on X".
  let topic = parts.filter((p) => !isBrand(p)).sort((a, b) => b.length - a.length)[0] ?? "";

  if (!topic) {
    // No usable title: fall back to the last part of the address, "/tools/figma-to-code" -> "figma to code".
    try {
      const slug = new URL(f.url).pathname.split("/").filter(Boolean).pop() ?? "";
      topic = clean(decodeURIComponent(slug).replace(/\.[a-z0-9]+$/i, "").replace(/[-_+]+/g, " "));
      if (topic) topic = topic[0].toUpperCase() + topic.slice(1);
    } catch {
      topic = "";
    }
  }
  topic = topic.slice(0, 200).trim();
  if (topic.length < 3) return { topic: "", keyword: "" };

  const keyword = topic
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100)
    .trim();
  return { topic, keyword: keyword.length >= 2 ? keyword : "" };
}

export type ArticleForPage = { runId: string; status: string; topic: string };

/**
 * The latest article started from each of these pages for this issue, keyed by URL.
 * Matched on issue and URL, not on the finding's row, so it still shows after the site is audited again.
 */
export async function articlesForPages(tx: Tx, issueCode: string, urls: string[]): Promise<Map<string, ArticleForPage>> {
  const found = new Map<string, ArticleForPage>();
  if (urls.length === 0) return found;
  const rows = await tx.query<{ id: string; status: string; topic: string; url: string }>(
    `select distinct on (source ->> 'url') id, status, topic, source ->> 'url' as url
       from runs
      where source ->> 'kind' = 'audit_finding' and source ->> 'issueCode' = $1 and source ->> 'url' = any($2::text[])
      order by source ->> 'url', created_at desc`,
    [issueCode, urls],
  );
  for (const r of rows) found.set(r.url, { runId: r.id, status: r.status, topic: r.topic });
  return found;
}

/** A run that ended without an article leaves the finding open for another try. */
export const canRetry = (status: string) => ["rejected", "halted", "failed", "needs_human"].includes(status);
