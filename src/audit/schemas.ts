import { z } from "zod";

/** One crawled URL, reduced to what the checks need. */
export const CrawledPage = z.object({
  url: z.string(),
  statusCode: z.number().int(),
  /** "html" for pages, "redirect" for 3xx, "broken" for failed fetches. */
  resourceType: z.string(),
  redirectTo: z.string().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  h1Count: z.number().int(),
  canonical: z.string().nullable(),
  wordCount: z.number().int(),
  clickDepth: z.number().int().nullable(),
  internalLinksCount: z.number().int(),
  inboundLinksCount: z.number().int(),
  duplicateContent: z.boolean(),
  linksToBrokenPages: z.boolean(),
  sizeBytes: z.number().int(),
  lcpMs: z.number().nullable(),
  cls: z.number().nullable(),
  /** The crawler's own yes/no observations about the page (e.g. is_orphan_page, redirect_chain). */
  flags: z.record(z.string(), z.boolean()),
});
export type CrawledPage = z.infer<typeof CrawledPage>;

/** Site-wide facts from the crawl. null = the crawler did not report it. */
export const SiteInfo = z.object({
  domain: z.string(),
  hasSitemap: z.boolean().nullable(),
  hasRobotsTxt: z.boolean().nullable(),
  hasSsl: z.boolean().nullable(),
  redirectsHttpToHttps: z.boolean().nullable(),
  returns404ForMissingPages: z.boolean().nullable(),
});
export type SiteInfo = z.infer<typeof SiteInfo>;

export const Severity = z.enum(["error", "warning", "notice"]);
export type Severity = z.infer<typeof Severity>;

export type Finding = {
  issueCode: string;
  /** null for a site-wide finding. */
  url: string | null;
  detail: string;
};

export type Check = (input: { pages: CrawledPage[]; site: SiteInfo }) => Finding[];
