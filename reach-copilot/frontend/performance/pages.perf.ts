import { loadavg } from "node:os";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { organizationPath } from "../e2e/organizations";
import { field, OVERVIEW, submitSignIn } from "../e2e/people";

// The product brief section 25. The numbers are printed, not asserted: a busy machine is not a fault of
// the app. What does not depend on the machine is asserted.
const TARGET_MS = 2500;
const ROUNDS = Number(process.env.ROUNDS ?? 10);

interface Case {
  name: string;
  path: string;
  /** What a person came for. All of it must be there. */
  content: (page: Page) => Locator[];
  /** Words that only this page's own code has. */
  ownWords: string;
}

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

const PAGES: Case[] = [
  {
    name: "Overview",
    path: "",
    content: (page) => [heading(page, "Needs your attention"), heading(page, "Replies published")],
    ownWords: "Best new opportunities",
  },
  {
    name: "Opportunities",
    path: "/opportunities",
    content: (page) => [page.getByRole("list", { name: "Opportunities" }).getByRole("listitem").first()],
    ownWords: "Reddit threads worth answering. The AI",
  },
  {
    name: "Reply Studio",
    path: "/replies/:thread",
    content: (page) => [page.getByRole("textbox").first(), heading(page, "Approval")],
    ownWords: "Prepare a helpful reply here",
  },
  {
    name: "Published Replies",
    path: "/published",
    content: (page) => [page.getByText(/^[\d,]+ replies$/), page.getByRole("link", { name: /^Made-up question/ }).first()],
    ownWords: "Your team enters the status and upvotes by hand",
  },
  {
    name: "Analytics",
    path: "/analytics",
    content: (page) => [heading(page, "Reply survival")],
    ownWords: "What your searches found, what became of it",
  },
];

function report(name: string, times: number[], more = "") {
  const sorted = times.toSorted((a, b) => a - b);
  const middle = Math.round(sorted[Math.floor((sorted.length - 1) / 2)]);
  const worst = Math.round(sorted.at(-1)!);
  const miss = worst >= TARGET_MS ? "  OVER 2.5 s" : "";
  console.log(`${name.padEnd(34)} middle ${middle} ms, slowest ${worst} ms${miss}${more}`);
}

function load() {
  console.log(`Load ${loadavg().map((average) => average.toFixed(1)).join(", ")}`);
}

async function signIn(page: Page, email = "largest-0@example.com") {
  await page.goto("/sign-in");
  await submitSignIn(page, email);
  await expect(page).toHaveURL(OVERVIEW);
  const base = organizationPath(page);
  const answer = await page.request.get(`/api/v1${base}/replies?page_size=25`);
  const { items } = (await answer.json()) as { items: { thread_id: string }[] };
  for (const { thread_id: thread } of items) {
    const reply = await page.request.get(`/api/v1${base}/threads/${thread}/reply`);
    const { missing } = (await reply.json()) as { missing: unknown[] };
    if (missing.length === 0) return { base, thread }; // Some subreddits do not allow AI drafts.
  }
  throw new Error("The AI may work on none of the newest replies");
}

/** Milliseconds from asking for the address until the content is on the screen. */
async function open(page: Page, address: string, content: (page: Page) => Locator[]) {
  const start = performance.now();
  await page.goto(address, { waitUntil: "commit" });
  for (const part of content(page)) await part.waitFor();
  return performance.now() - start;
}

test("each page shows its content and loads only its own code", async ({ page, browser }) => {
  const { base, thread } = await signIn(page);
  const signedIn = await page.context().storageState();
  load();
  const scripts = new Map<string, Map<string, string>>();
  for (const { name, path, content } of PAGES) {
    const address = base + path.replace(":thread", thread);
    const first: number[] = [];
    const again: number[] = [];
    let kilobytes = 0;
    let requests = 0;
    for (let round = 0; round < ROUNDS; round++) {
      // A browser that has never been here, then the same one with the files it kept.
      const context = await browser.newContext({ storageState: signedIn });
      const visitor = await context.newPage();
      const code = new Map<string, string>();
      const sizes: Promise<number>[] = [];
      requests = 0;
      let isFirst = true;
      visitor.on("response", (response) => {
        if (!isFirst) return;
        const url = response.url();
        if (url.includes("/api/v1/")) requests += 1;
        if (!url.includes("/_next/static/") || !url.includes(".js")) return;
        sizes.push(response.request().sizes().then(({ responseBodySize }) => responseBodySize));
        if (round === 0) void response.text().then((text) => code.set(url, text));
      });
      first.push(await open(visitor, address, content));
      if (round === 0) {
        await visitor.waitForLoadState("networkidle");
        // Later the menu fetches other pages ahead, without holding up this one.
        const html = await (await visitor.request.get(address)).text();
        scripts.set(name, new Map([...code].filter(([url]) => html.includes(new URL(url).pathname))));
      }
      kilobytes = (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0) / 1000;
      isFirst = false;
      again.push(await open(visitor, address, content));
      await context.close();
    }
    report(`${name}, first visit`, first, `, ${Math.round(kilobytes)} kB of scripts, ${requests} API requests`);
    report(`${name}, files kept`, again);
  }
  load();

  for (const { name, ownWords } of PAGES) {
    for (const [other, code] of scripts) {
      const has = [...code.values()].some((text) => text.includes(ownWords));
      expect(has, `${other} loads the code of ${name}`).toBe(other === name);
    }
  }
});

test("an AI job that never ends does not hold up moving between pages", async ({ page }) => {
  // The largest organization has used up its plan.
  const { base, thread } = await signIn(page, "growth-1-0@example.com");
  const studio = PAGES.find(({ name }) => name === "Reply Studio")!;
  await open(page, `${base}/replies/${thread}`, studio.content);
  const prepare = page.getByRole("button", { name: /^(Prepare again|Research)/ });
  // The job of an earlier run can still be waiting. Then there is no button, and that is enough.
  if (await prepare.isVisible()) {
    const answer = page.waitForResponse((response) => response.url().endsWith("/reply/prepare"));
    const start = performance.now();
    await prepare.click();
    expect((await answer).status()).toBe(202);
    report("Starting the AI", [performance.now() - start]);
  }
  await expect(prepare).toBeHidden();

  load();
  const menu = page.getByRole("navigation", { name: "Main" });
  const moves = new Map<string, number[]>();
  for (let round = 0; round < ROUNDS; round++) {
    for (const { name, content } of PAGES.filter(({ name }) => name !== "Reply Studio")) {
      const link = menu.getByRole("link", { name });
      const clicked = performance.now();
      await link.click();
      for (const part of content(page)) await part.filter({ visible: true }).first().waitFor();
      moves.set(name, [...(moves.get(name) ?? []), performance.now() - clicked]);
    }
  }
  for (const [name, times] of moves) report(`To ${name}, AI still running`, times);
  load();
});

test("long lists come in pages, and typing sends one request", async ({ page }) => {
  const { base } = await signIn(page);
  const asked: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/\/(threads|published-replies|replies)$/.test(url.pathname) && url.pathname.startsWith("/api"))
      asked.push(url);
  });
  for (const [path, list] of [
    ["/opportunities", "threads"],
    ["/published", "published-replies"],
    ["/replies", "replies"],
  ]) {
    asked.length = 0;
    await page.goto(`${base}${path}`);
    await expect(page.getByRole("button", { name: "Next" }).first()).toBeVisible();
    expect(asked.length).toBeGreaterThan(0);
    for (const url of asked) expect(Number(url.searchParams.get("page_size"))).toBeLessThanOrEqual(50);

    asked.length = 0;
    const answer = page.waitForResponse((response) => response.url().includes("search=refunds"), {
      timeout: 15_000,
    });
    await field(page, "Search").pressSequentially("refunds", { delay: 100 });
    await answer;
    await page.waitForLoadState("networkidle");
    const searches = asked.filter(({ pathname }) => pathname.endsWith(list));
    expect(searches.map((url) => url.searchParams.get("search"))).toEqual(["refunds"]);
  }
});
