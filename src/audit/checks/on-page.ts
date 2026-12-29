import type { Check, CrawledPage, Finding } from "../schemas";

const norm = (s: string | null) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** URLs grouped by a shared value, keeping only values used by 2+ pages. */
function duplicates(pages: CrawledPage[], value: (p: CrawledPage) => string | null) {
  const groups = new Map<string, string[]>();
  for (const p of pages) {
    const key = norm(value(p));
    if (key) groups.set(key, [...(groups.get(key) ?? []), p.url]);
  }
  return [...groups.values()].filter((urls) => urls.length > 1);
}

export const onPageChecks: Check = ({ pages }) => {
  const out: Finding[] = [];
  const add = (issueCode: string, url: string, detail = "") => out.push({ issueCode, url, detail });

  // Only pages that loaded and are the canonical version of themselves: a page
  // that points its canonical elsewhere is not meant to rank on its own.
  const live = pages.filter(
    (p) => p.resourceType === "html" && p.statusCode === 200 && (!p.canonical || norm(p.canonical) === norm(p.url)),
  );

  for (const p of live) {
    const title = (p.title ?? "").trim();
    const description = (p.description ?? "").trim();

    if (!title) add("title-missing", p.url);
    else if (title.length > 70) add("title-too-long", p.url, `${title.length} characters: ${title}`);
    else if (title.length < 30) add("title-too-short", p.url, `${title.length} characters: ${title}`);

    if (!description) add("description-missing", p.url);
    else if (description.length > 160) add("description-too-long", p.url, `${description.length} characters`);

    if (p.h1Count === 0) add("h1-missing", p.url);
    else if (p.h1Count > 1) add("h1-multiple", p.url, `${p.h1Count} H1 headings`);

    if (p.wordCount < 200) add("thin-content", p.url, `${p.wordCount} words`);
    if (p.duplicateContent) add("duplicate-content", p.url);
  }

  for (const urls of duplicates(live, (p) => p.title)) {
    for (const url of urls) add("title-duplicate", url, `Same title as ${urls.length - 1} other page(s)`);
  }
  for (const urls of duplicates(live, (p) => p.description)) {
    for (const url of urls) add("description-duplicate", url, `Same description as ${urls.length - 1} other page(s)`);
  }
  return out;
};
