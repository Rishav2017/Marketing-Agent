import { crawlabilityChecks } from "./checks/crawlability";
import { onPageChecks } from "./checks/on-page";
import { issue, THEMES, type Theme } from "./issues";
import type { Check, CrawledPage, Finding, SiteInfo } from "./schemas";

const CHECKS: Check[] = [crawlabilityChecks, onPageChecks];

export type AuditResult = {
  findings: Finding[];
  healthScore: number;
  themeScores: Record<Theme, number>;
};

/**
 * Score from 0 to 100: the share of crawled URLs that are clean.
 * A URL with any error counts as fully unhealthy, one with only warnings as
 * 40% unhealthy, notices do not count. Each site-wide error costs 5 points
 * and each site-wide warning 2.
 */
export function score(findings: Finding[], pageCount: number): number {
  const worst = new Map<string, number>();
  let siteWide = 0;
  for (const f of findings) {
    const severity = issue(f.issueCode)?.severity;
    const weight = severity === "error" ? 1 : severity === "warning" ? 0.4 : 0;
    if (f.url === null) siteWide += severity === "error" ? 5 : severity === "warning" ? 2 : 0;
    else worst.set(f.url, Math.max(worst.get(f.url) ?? 0, weight));
  }
  const unhealthy = [...worst.values()].reduce((a, b) => a + b, 0);
  const base = pageCount > 0 ? 100 * (1 - unhealthy / pageCount) : 100;
  return Math.max(0, Math.min(100, Math.round(base - siteWide)));
}

/** Pure: crawled pages in, findings and scores out. */
export function analyse(pages: CrawledPage[], site: SiteInfo): AuditResult {
  const findings = CHECKS.flatMap((check) => check({ pages, site })).filter((f) => issue(f.issueCode));
  const themeScores = Object.fromEntries(
    (Object.keys(THEMES) as Theme[]).map((theme) => [
      theme,
      score(findings.filter((f) => issue(f.issueCode)!.theme === theme), pages.length),
    ]),
  ) as Record<Theme, number>;
  return { findings, healthScore: score(findings, pages.length), themeScores };
}
