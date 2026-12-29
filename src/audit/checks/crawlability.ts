import type { Check, Finding } from "../schemas";

export const crawlabilityChecks: Check = ({ pages, site }) => {
  const out: Finding[] = [];
  const add = (issueCode: string, url: string | null, detail = "") => out.push({ issueCode, url, detail });

  if (site.hasSitemap === false) add("no-sitemap", null);
  if (site.hasRobotsTxt === false) add("no-robots-txt", null);
  if (site.redirectsHttpToHttps === false) add("no-https-redirect", null);
  if (site.returns404ForMissingPages === false) add("soft-404", null);

  for (const p of pages) {
    if (p.statusCode >= 500) add("page-5xx", p.url, `Status ${p.statusCode}`);
    else if (p.statusCode >= 400) add("page-4xx", p.url, `Status ${p.statusCode}`);

    if (p.flags.redirect_chain) add("redirect-chain", p.url, p.redirectTo ? `Redirects to ${p.redirectTo}` : "");

    // The rest only makes sense for pages that loaded.
    if (p.resourceType !== "html" || p.statusCode !== 200) continue;

    if (p.linksToBrokenPages) add("links-to-broken-pages", p.url);
    if (p.flags.has_links_to_redirects) add("links-to-redirects", p.url);

    if (p.flags.canonical_to_broken) add("canonical-broken", p.url, `Canonical: ${p.canonical ?? "unknown"}`);
    else if (p.flags.canonical_to_redirect || p.flags.canonical_chain || p.flags.recursive_canonical)
      add("canonical-problem", p.url, `Canonical: ${p.canonical ?? "unknown"}`);
    else if (!p.canonical) add("no-canonical", p.url);
  }
  return out;
};
