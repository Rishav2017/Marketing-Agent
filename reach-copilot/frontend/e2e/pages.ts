import { readdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { organizationPath } from "./organizations";

const ORGANIZATION = "/organizations/[organizationId]";
const NO_ID = "00000000-0000-4000-8000-000000000000";

/**
 * The address of every page, read from the folders in src/app. A new page is in this list by
 * itself. Only a new [part] needs a value in `addressOf`.
 */
const all = readdirSync("src/app", { recursive: true, encoding: "utf8" })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => `/${file.replace(/\/?page\.tsx$/, "").replace(/\([^)]*\)\//g, "")}`)
  .sort();

export const publicPages = [...all.filter((page) => !page.startsWith(ORGANIZATION)), "/no-such-page"];
export const organizationPages = all.filter((page) => page.startsWith(ORGANIZATION));

/** Fills in the [parts] with what the organization on the page has. */
export async function addressOf(route: string, page: Page) {
  if (!route.startsWith(ORGANIZATION)) return route;
  const organization = organizationPath(page);
  async function first(list: string) {
    const answer = await page.request.get(`/api/v1${organization}${list}`);
    return ((await answer.json()) as { items: Record<string, string>[] }).items[0];
  }
  let address = route.replace(ORGANIZATION, organization).replace("[...missing]", "no-such-page");
  if (address.includes("[threadId]")) {
    // An organization without threads shows that this one does not exist.
    address = address.replace("[threadId]", (await first("/threads"))?.id ?? NO_ID);
  }
  if (address.includes("[publishedReplyId]")) {
    address = address.replace("[publishedReplyId]", (await first("/published-replies"))?.id ?? NO_ID);
  }
  if (address.includes("[subreddit]")) {
    address = address.replace("[subreddit]", (await first("/policies"))?.subreddit ?? "sample");
  }
  if (address.includes("[")) throw new Error(`Say in e2e/pages.ts what to put in ${address}`);
  return address;
}
