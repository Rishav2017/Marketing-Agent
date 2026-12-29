import type { Severity } from "./schemas";

export type Theme = "crawlability" | "on-page";
export const THEMES: Record<Theme, string> = {
  crawlability: "Crawlability and indexing",
  "on-page": "On-page",
};

export type Issue = { theme: Theme; severity: Severity; title: string; why: string; fix: string };

/**
 * Every issue the audit can raise. Severity follows the usual three levels:
 * errors hurt rankings or block indexing, warnings are worth fixing,
 * notices are informational.
 */
export const ISSUES = {
  "page-4xx": {
    theme: "crawlability",
    severity: "error",
    title: "Pages returning a 4xx error",
    why: "Visitors and search engines reach a dead end, and any links pointing to the page are wasted.",
    fix: "Restore the page, or redirect its URL (301) to the closest relevant page, and update internal links that point to it.",
  },
  "page-5xx": {
    theme: "crawlability",
    severity: "error",
    title: "Pages returning a 5xx server error",
    why: "Search engines slow down crawling of sites that return server errors and may drop the pages from the index.",
    fix: "Check server logs for the failing route and fix the underlying error.",
  },
  "links-to-broken-pages": {
    theme: "crawlability",
    severity: "error",
    title: "Pages linking to broken pages",
    why: "Broken internal links waste crawl budget and frustrate visitors.",
    fix: "Update or remove the links that point to pages returning errors.",
  },
  "canonical-broken": {
    theme: "crawlability",
    severity: "error",
    title: "Canonical points to a broken page",
    why: "The page tells search engines its preferred version is a URL that does not load, so it may not be indexed at all.",
    fix: "Point the canonical tag at a working URL, normally the page itself.",
  },
  "no-https-redirect": {
    theme: "crawlability",
    severity: "error",
    title: "HTTP does not redirect to HTTPS",
    why: "The site is reachable over an insecure connection, and search engines may index both versions as duplicates.",
    fix: "Add a permanent (301) redirect from every http:// URL to its https:// equivalent.",
  },
  "redirect-chain": {
    theme: "crawlability",
    severity: "warning",
    title: "Redirect chains",
    why: "Each extra hop slows the page down and search engines may stop following long chains.",
    fix: "Redirect the first URL straight to the final destination.",
  },
  "canonical-problem": {
    theme: "crawlability",
    severity: "warning",
    title: "Canonical points to a redirect or forms a chain",
    why: "A canonical should name the final, indexable URL. Anything else sends search engines a mixed signal.",
    fix: "Set the canonical to the final URL that returns 200 and has a self-referencing canonical.",
  },
  "no-sitemap": {
    theme: "crawlability",
    severity: "warning",
    title: "No XML sitemap found",
    why: "A sitemap helps search engines discover every page, especially new or deep ones.",
    fix: "Generate sitemap.xml, reference it in robots.txt and submit it in Google Search Console.",
  },
  "no-robots-txt": {
    theme: "crawlability",
    severity: "warning",
    title: "No robots.txt found",
    why: "Without robots.txt you cannot steer crawlers away from unimportant URLs or point them to the sitemap.",
    fix: "Add a robots.txt at the site root, even a minimal one that allows everything and lists the sitemap.",
  },
  "soft-404": {
    theme: "crawlability",
    severity: "warning",
    title: "Missing pages do not return a 404 status",
    why: "When a non-existent URL returns 200, search engines can index empty or error pages.",
    fix: "Make the server return a 404 status code for URLs that do not exist.",
  },
  "links-to-redirects": {
    theme: "crawlability",
    severity: "notice",
    title: "Pages linking to redirected URLs",
    why: "The link still works, but every click and crawl takes an unnecessary extra step.",
    fix: "Update the links to point straight at the final URL.",
  },
  "no-canonical": {
    theme: "crawlability",
    severity: "notice",
    title: "Pages without a canonical tag",
    why: "Without a canonical, URL variants (tracking parameters, trailing slashes) can be indexed as separate pages.",
    fix: "Add a self-referencing canonical tag to each indexable page.",
  },
  "title-missing": {
    theme: "on-page",
    severity: "error",
    title: "Pages without a title tag",
    why: "The title is the main headline in search results and a strong relevance signal. Without one, search engines make one up.",
    fix: "Add a unique, descriptive <title> to each page.",
  },
  "title-duplicate": {
    theme: "on-page",
    severity: "error",
    title: "Duplicate title tags",
    why: "Pages sharing a title look the same in search results and compete with each other.",
    fix: "Give each page a title that describes what is unique about it.",
  },
  "duplicate-content": {
    theme: "on-page",
    severity: "error",
    title: "Duplicate content",
    why: "Search engines pick one version to show and may ignore the rest, so the pages split their ranking signals.",
    fix: "Merge the pages, differentiate their content, or set a canonical to the version you want indexed.",
  },
  "title-too-long": {
    theme: "on-page",
    severity: "warning",
    title: "Title tags longer than 70 characters",
    why: "Long titles are cut off in search results, hiding part of the message.",
    fix: "Shorten the title to 60 to 70 characters, keeping the main keyword near the start.",
  },
  "title-too-short": {
    theme: "on-page",
    severity: "warning",
    title: "Title tags shorter than 30 characters",
    why: "Very short titles miss the chance to describe the page and include relevant keywords.",
    fix: "Expand the title to describe the page more fully.",
  },
  "description-missing": {
    theme: "on-page",
    severity: "warning",
    title: "Pages without a meta description",
    why: "Search engines write their own snippet, which is often less compelling and lowers click-through.",
    fix: "Write a meta description of 120 to 160 characters that says what the page offers.",
  },
  "description-duplicate": {
    theme: "on-page",
    severity: "warning",
    title: "Duplicate meta descriptions",
    why: "Identical snippets make different pages look the same in search results.",
    fix: "Write a distinct description for each page.",
  },
  "h1-missing": {
    theme: "on-page",
    severity: "warning",
    title: "Pages without an H1 heading",
    why: "The H1 tells visitors and search engines what the page is about.",
    fix: "Add one H1 that states the page's main topic.",
  },
  "thin-content": {
    theme: "on-page",
    severity: "warning",
    title: "Pages with fewer than 200 words",
    why: "Pages with very little text rarely rank, and many of them can lower how the whole site is judged.",
    fix: "Expand the page with useful content, merge it into a related page, or exclude it from indexing if it is not meant to rank.",
  },
  "description-too-long": {
    theme: "on-page",
    severity: "notice",
    title: "Meta descriptions longer than 160 characters",
    why: "The end of the description is cut off in search results.",
    fix: "Trim the description to about 160 characters, with the key message first.",
  },
  "h1-multiple": {
    theme: "on-page",
    severity: "notice",
    title: "Pages with more than one H1",
    why: "Several H1s blur what the page's main topic is.",
    fix: "Keep one H1 and turn the others into H2s.",
  },
} satisfies Record<string, Issue>;

export type IssueCode = keyof typeof ISSUES;
export const issue = (code: string): Issue | undefined => (ISSUES as Record<string, Issue>)[code];
