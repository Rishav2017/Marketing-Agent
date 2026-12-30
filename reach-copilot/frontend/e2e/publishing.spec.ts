import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { field, newPerson, OVERVIEW } from "./people";
import { test } from "./test";

const AT = "2026-12-20T10:00:00Z";
const TEXT = "Start with one shared inbox.\n\nI work at Acme, so I'm biased.";

// The answers about the approved reply are made up here, so this needs no research, drafts or
// approval first: whole-path.spec.ts goes through those with the tests' scripted AI. What this
// tests is the browser: it must let us copy and open a tab after waiting for the server.
test("copy the approved reply, open the thread and say where it was posted", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await newPerson(page);
  await expect(page).toHaveURL(OVERVIEW);
  const overview = new URL(page.url()).pathname;
  const threadId = await page.evaluate(async (organization) => {
    const answer = await fetch(`/api/v1${organization}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://www.reddit.com/r/SaaS/comments/demo0e2e02/" }),
    });
    return ((await answer.json()) as { id: string }).id;
  }, overview);

  // A page of our own stands in for the thread, so that no test ever opens Reddit.
  const thread = new URL(`${overview}/notifications`, page.url()).href;
  let published: { url: string } | null = null;
  const reply = `**/threads/${threadId}/reply`;
  await page.route(`${reply}/workflow`, (route) =>
    route.fulfill({
      json: {
        drafts: [],
        last_closed: null,
        daily_limit: null,
        current: {
          id: "q1",
          draft_id: "d1",
          revision_number: 1,
          status: published ? "tracked" : "approved",
          submitted_at: AT,
          submitted_by_email: "mira@example.com",
          approved_at: AT,
          approved_by_email: "mira@example.com",
          poster: { name: "Mira", reddit_username: "mira_acme" },
          opened_at: null,
          published_at: published && AT,
          comment: null,
          end_reason: null,
          closed_at: null,
          closed_by_email: null,
          blocked_by: [],
        },
      },
    }),
  );
  const warnings = [{ code: "low_karma", message: "Your account has 50 karma." }];
  await page.route(`${reply}/requests/q1/publishing`, (route) =>
    route.fulfill({ json: { is_publisher: true, warnings, published } }),
  );
  await page.route(`${reply}/requests/q1/open`, (route) =>
    route.fulfill({ json: { text: TEXT, thread_url: thread, warnings } }),
  );
  await page.route(`${reply}/requests/q1/publish`, (route) => {
    published = route.request().postDataJSON() as { url: string };
    return route.fulfill({ status: 201, json: published });
  });

  await page.goto(`${overview}/replies/${threadId}`);
  await expect(page.getByText("Your account has 50 karma.")).toBeVisible();
  const tab = context.waitForEvent("page");
  await page.getByRole("button", { name: "Copy reply and open thread" }).click();
  const opened = await tab;
  await expect(opened).toHaveURL(thread);
  expect(await opened.evaluate(() => window.opener)).toBeNull();
  await opened.close();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(TEXT);

  await page.getByRole("button", { name: "I posted it" }).click();
  await expectAccessible(page);
  if (process.env.SCREENSHOTS)
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/publish-wide.png`, fullPage: true });
  await page.setViewportSize({ width: 320, height: 700 });
  await expectAccessible(page);
  if (process.env.SCREENSHOTS)
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/publish-320.png`, fullPage: true });

  const address = "https://www.reddit.com/r/SaaS/comments/demo0e2e02/comment/kx1/";
  await field(page, "Address of your reply").fill(address);
  await page.getByRole("button", { name: "Mark as published" }).click();
  await expect(page.getByRole("link", { name: "See the reply on Reddit" })).toHaveAttribute(
    "href",
    address,
  );
});
