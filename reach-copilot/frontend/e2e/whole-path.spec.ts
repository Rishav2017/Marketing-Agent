import { expect, type Page } from "@playwright/test";
import { expectJobResult } from "./jobs";
import { organizationPath } from "./organizations";
import { field, newPerson, OVERVIEW } from "./people";
import { RULES, standInForReddit } from "./replies";
import { test } from "./test";

const EXPERIENCE = "I ran a shared inbox at my last job, and it took us a week to trust it.";

/** Waits for the new page, because the one before it can show the same threads. */
async function open(page: Page, entry: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: entry }).click();
  await expect(page.getByRole("heading", { level: 1, name: entry })).toBeVisible();
}

// The product brief section 27. Everything is done in the page, as a person would.
test("the whole way from signing up to a reply in analytics", async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const reddit = await standInForReddit(context);

  await newPerson(page, "Acme Labs");
  await expect(page).toHaveURL(OVERVIEW);

  await test.step("add a website and confirm the profile", async () => {
    await page.goto(`${organizationPath(page)}/setup`);
    await field(page, "Website address").fill("acme.example");
    await page.getByRole("button", { name: "Read my website" }).click();
    await expectJobResult(page.getByRole("heading", { name: "Check what we found" }));
    await field(page, "Company name").fill("Acme Labs");
    await field(page, "Product name").fill("Acme Desk");
    await page.getByRole("button", { name: "Add subreddit" }).click();
    await page.keyboard.type("r/sample");
    await page.getByRole("button", { name: "Confirm and save" }).click();
    await expect(page.getByRole("heading", { name: "Your profile is saved. What next?" })).toBeFocused();
  });

  await test.step("say who posts, and give the AI a fact", async () => {
    await page.goto(`${organizationPath(page)}/settings/identities`);
    await page.getByRole("button", { name: "Add an identity" }).click();
    await field(page, "Name").fill("Mira");
    await field(page, "Job title").fill("Support lead");
    await field(page, "Reddit username").fill("mira_acme");
    await field(page, "Disclosure statement").fill("I work at Acme Labs, so I'm biased.");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("main").getByText("u/mira_acme")).toBeVisible();

    await open(page, "Knowledge Base");
    await page.getByRole("tab", { name: "Pasted text" }).click();
    await field(page, "Name").fill("Price list");
    await field(page, "Text").fill(
      "Acme Desk is a shared inbox for small support teams and costs $29 per month.",
    );
    await page.getByRole("button", { name: "Add text" }).click();
    const source = page.getByRole("listitem").filter({ hasText: "Price list" });
    await expectJobResult(source.getByText("Ready", { exact: true }));
  });

  await test.step("add a keyword and run discovery", async () => {
    await page.goto(`${organizationPath(page)}/settings/lists`);
    await page.getByRole("button", { name: "Add keywords" }).click();
    await page.getByRole("dialog").getByLabel("Keywords").fill("shared inbox");
    await page.getByRole("dialog").getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("list", { name: "Keywords" })).toContainText("shared inbox");

    await open(page, "Ranking Threads");
    await page.getByRole("button", { name: "Scan now" }).click();
    await expectJobResult(page.getByText(/^Last scan:/));
  });

  await test.step("review the opportunities and open the best one", async () => {
    await open(page, "Opportunities");
    // Next.js keeps the page before this one, hidden.
    const threads = page.getByRole("listitem").filter({ visible: true });
    const best = threads.filter({ hasText: "Sample thread 1:" }).first();
    await expect(best).toContainText(/Score \d+ of 100/);
    await best.getByRole("link", { name: /Sample thread 1:/ }).click();
    await expect(page.getByText("The writer looks for an inbox.")).toBeVisible();
    await page.getByRole("link", { name: "Write a reply" }).click();
    await expect(page.getByText("Missing before work can start")).toBeVisible();
  });
  const studio = page.url();

  await test.step("confirm the subreddit's policy", async () => {
    await page.getByRole("link", { name: "Open the rules of r/sample" }).click();
    await field(page, "Rules").fill(RULES);
    await page.getByRole("button", { name: "Let the AI read them" }).click();
    await expectJobResult(page.getByRole("button", { name: "Review and confirm" }));
    await page.getByRole("button", { name: "Review and confirm" }).click();
    await page.getByRole("button", { name: "Confirm policy" }).click();
    await expect(page.getByRole("heading", { name: "Confirmed policy" })).toBeVisible();
  });

  await test.step("add the thread's text and generate drafts", async () => {
    await page.goto(studio);
    await field(page, "Text of the post").fill(
      "Our support inbox is a mess every Monday. What should a team of six use?",
    );
    await page.getByRole("button", { name: "Save the text" }).click();
    await page.getByRole("button", { name: "Research and write two drafts" }).click();
    await expectJobResult(page.getByRole("button", { name: "Edit: Comparison" }));
    await expect(page.getByText("The AI may name your product")).toBeVisible();
  });

  await test.step("verify, edit and approve", async () => {
    // The AI leaves a place for the person's own experience, and nothing passes until it is filled.
    const submit = page.getByRole("button", { name: "Submit for approval: Comparison" });
    await expectJobResult(submit);
    await expect(submit).toBeDisabled();
    await page.getByRole("button", { name: "Edit: Comparison" }).click();
    const text = await field(page, "Reply").inputValue();
    expect(text).toContain("I work at Acme Labs, so I'm biased.");
    expect(text).toContain("Acme Desk is one option for small support teams, at $29 per month.");
    await field(page, "Reply").fill(text.replace("[Add your own experience here]", EXPERIENCE));
    await page.getByRole("button", { name: "Save and check" }).click();
    await expect(submit).toBeEnabled({ timeout: 45_000 });
    await expect(page.getByText("No problem was found.")).toBeVisible();
    await submit.click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(/^Approved by .* for Mira \(u\/mira_acme\) to post/)).toBeVisible();
  });

  await test.step("copy the reply, open the thread and mark it published", async () => {
    const tab = context.waitForEvent("page");
    await page.getByRole("button", { name: "Copy reply and open thread" }).click();
    const thread = await tab;
    await expect(thread.getByRole("heading", { name: "Not Reddit" })).toBeVisible();
    const address = `${thread.url().replace("/comments/", "/r/sample/comments/")}sample_thread/kx1/`;
    await thread.close();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(EXPERIENCE);

    await page.getByRole("button", { name: "I posted it" }).click();
    await field(page, "Address of your reply").fill(address);
    await page.getByRole("button", { name: "Mark as published" }).click();
    await expect(page.getByRole("link", { name: "See the reply on Reddit" })).toBeVisible();
  });

  await test.step("record its status", async () => {
    await open(page, "Published Replies");
    const row = page.getByRole("row").filter({ hasText: "Sample thread 1:" });
    await expect(row).toContainText("Unknown");
    await row.getByRole("link").first().click();
    await page.getByRole("button", { name: "Update status" }).click();
    await field(page, "Status").click();
    await page.getByRole("option", { name: "Live: everyone can see it" }).click();
    await page.getByRole("dialog").getByLabel("Upvotes").fill("7");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("table", { name: "Check history" })).toContainText(/Live\s*7/);
    await open(page, "Published Replies");
    await expect(row).toContainText("Live");
  });

  await test.step("see it in analytics", async () => {
    await open(page, "Analytics");
    const figure = (title: string) =>
      page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    await expect(figure("Threads found")).toContainText("Measured");
    await expect(figure("Approval rate")).toContainText("1 of 1");
    await expect(figure("Publishing rate")).toContainText("1 of 1");
    await expect(figure("Reply survival")).toContainText("1 of 1");
    await expect(figure("Upvotes")).toContainText(/7/);
    const table = page.getByRole("table", { name: "Figures by subreddit" });
    await expect(table.getByRole("row", { name: /^r\/sample/ })).toContainText("1 of 1");
  });

  // Opening the thread was the only time that anything went to Reddit's address.
  expect(reddit).toHaveLength(1);
});
