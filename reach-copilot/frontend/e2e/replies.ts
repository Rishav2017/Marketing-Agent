import { expect, type BrowserContext, type Page } from "@playwright/test";
import { call, organizationPath } from "./organizations";

/** The AI of these tests (scripts/e2e_ai.py) reads this as: AI drafts and mentions are allowed. */
export const RULES = `Self-promotion is fine if you say that you built it.
Mention your product only if asked.
AI help with writing is okay.`;

/** Every request to Reddit gets this page instead. Returns the addresses that were asked for. */
export async function standInForReddit(context: BrowserContext) {
  const asked: string[] = [];
  await context.route(/^https?:\/\/([^/]+\.)?(reddit\.com|redd\.it)\//, (route) => {
    asked.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<title>Thread</title><h1>Not Reddit</h1>" });
  });
  return asked;
}

export async function read<Answer>(page: Page, path: `/${string}`) {
  const answer = await page.request.get(`${new URL(page.url()).origin}/api/v1${path}`);
  expect(answer.ok(), `${path}: ${await answer.text()}`).toBe(true);
  return (await answer.json()) as Answer;
}

/** Like `call`, for requests that may be refused. */
export function send(page: Page, method: "POST" | "PUT" | "PATCH", path: `/${string}`, data?: object) {
  const { origin } = new URL(page.url());
  return page.request.fetch(`${origin}/api/v1${path}`, { method, data, headers: { Origin: origin } });
}

/** Has the AI read the rules and confirms what it suggests, as the owner on the page. */
export async function confirmRules(page: Page, subreddit: string, rules = RULES) {
  const policy = `${organizationPath(page)}/policies/${subreddit}` as const;
  const sent = await call(page, `${policy}/proposals`, { rules_text: rules });
  const proposal = `${policy}/proposals/${((await sent.json()) as { id: string }).id}` as const;
  type Proposal = { status: string; recommendation: { policy: object } };
  await expect
    .poll(async () => (await read<Proposal>(page, proposal)).status, { timeout: 45_000 })
    .toBe("ready");
  const { recommendation } = await read<Proposal>(page, proposal);
  await call(page, `${proposal}/confirm`, { version: 0, policy: recommendation.policy });
}

/** The owner on the page will post, as Mira. */
export async function newPoster(page: Page) {
  const poster = await call(page, `${organizationPath(page)}/posters`, {
    name: "Mira",
    job_title: "Support lead",
    reddit_username: "mira_acme",
    disclosure: DISCLOSURE,
  });
  return ((await poster.json()) as { id: string }).id;
}

/** The company that `newOwner` makes. */
export const DISCLOSURE = "I work at Acme, so I'm biased.";

/** A thread with its text. Returns its reply's API path. */
export async function newThread(page: Page, community: string, post: string) {
  const threads = `${organizationPath(page)}/threads` as const;
  const id = Math.random().toString(36).slice(2, 9);
  const added = await call(page, threads, {
    url: `https://www.reddit.com/r/${community}/comments/${id}/`,
  });
  const thread = ((await added.json()) as { id: string }).id;
  const saved = await send(page, "PUT", `${threads}/${thread}/text`, { post, comments: "" });
  expect(saved.ok(), await saved.text()).toBe(true);
  return { id: thread, reply: `${threads}/${thread}/reply` as const };
}
