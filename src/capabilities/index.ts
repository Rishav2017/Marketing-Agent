import { assertCapabilities, type Capability } from "@/src/capability";
import { adsPlan } from "./ads-plan";
import { facebookPosts } from "./facebook-posts";
import { xPosts } from "./x-posts";
import { linkedinPosts } from "./linkedin-posts";
import { metaAdsPlan } from "./meta-ads-plan";
import { redditThreads } from "./reddit-threads";
import { seoArticle } from "./seo-article";
import { seoAudit } from "./seo-audit";
import { seoDomain } from "./seo-domain";
import { seoPositions } from "./seo-positions";

/**
 * The static registry: every capability the app can start. Adding an agent
 * means adding its module here. Nothing is discovered at runtime.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each entry has its own input type
export const capabilities: readonly Capability<any>[] = [seoArticle, seoAudit, redditThreads, seoDomain, seoPositions, linkedinPosts, facebookPosts, xPosts, adsPlan, metaAdsPlan];

// Fail at load, not at first use, if an entry breaks the contract.
assertCapabilities(capabilities);

export function getCapability(id: string): Capability<unknown> {
  const found = capabilities.find((c) => c.id === id);
  if (!found) throw new Error(`unknown capability: ${id}`);
  return found;
}
