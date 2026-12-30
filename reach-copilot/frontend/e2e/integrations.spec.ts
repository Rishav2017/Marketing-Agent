import { expect, type Page } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { field, newPerson } from "./people";
import { test } from "./test";

/** Set SCREENSHOTS to a folder to look at every step. */
async function check(page: Page, name: string) {
  await expectAccessible(page);
  if (!process.env.SCREENSHOTS) return;
  const width = page.viewportSize()?.width;
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(({ finished }) => finished)));
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${width}-${theme}.png`, fullPage: true });
  }
}

for (const width of [1280, 320]) {
  test(`see the services and set up the subreddit app at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await newPerson(page);
    await page.setViewportSize({ width, height: 800 });
    if (width < 1024) await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("link", { name: "Integrations" }).filter({ visible: true }).click();
    await expect(page.getByRole("heading", { name: "Integrations", level: 1 })).toBeVisible();

    const google = page.getByRole("listitem").filter({ hasText: "Google search" });
    await expect(google).toContainText("Offline stand-in");
    await expect(page.getByRole("listitem").filter({ hasText: "ChatGPT" })).toBeVisible();
    await expect(page.getByText("No answers yet.")).toBeVisible();
    await check(page, "integrations");

    await page.getByRole("link", { name: "Open the subreddit app" }).click();
    await expect(page.getByRole("heading", { name: "Subreddit app", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No answers yet" })).toBeVisible();
    await check(page, "app-empty");

    await field(page, "Subreddit").fill("r/AcmeHelpForCustomers");
    await page.getByRole("checkbox", { name: /moderates this subreddit/ }).click();
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByText(/does not stop an app that is already installed/)).toBeVisible();

    await page.getByRole("button", { name: "Add answer" }).click();
    await field(page, "Question").fill("How do I export my invoices for a whole year?");
    await field(page, "Other ways to ask it (optional)").fill("Where can I download invoices?");
    await field(page, "Answer").fill("Open Billing and choose Export.\n\nYou get one file for each month.");
    await check(page, "app-dialog");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Not approved")).toBeVisible();
    await page.getByRole("button", { name: /^Approve the answer/ }).click();
    await expect(page.getByText("Approved", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Edit the answer/ })).toBeFocused();
    await check(page, "app-filled");

    await page.getByRole("button", { name: "Prepare answers" }).click();
    await expect(field(page, "Text for the app")).toHaveValue(/export my invoices/);
    await check(page, "app-export");
    await page.keyboard.press("Escape");

    await page
      .getByRole("navigation", { name: "Breadcrumbs" })
      .getByRole("link", { name: "Integrations" })
      .click();
    await expect(page.getByText("1 of 1 answer approved.")).toBeVisible();
  });
}
