import { expectAccessible } from "./accessible";
import { expect, type Page } from "@playwright/test";
import { field, newPerson, OVERVIEW } from "./people";
import { test } from "./test";

/** A button or link of the page on screen. Next.js keeps the pages visited before it, hidden. */
function press(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true }).filter({ visible: true }).click();
}

function said(page: Page, text: string) {
  return expect(page.getByRole("region", { name: "Notifications" })).toContainText(text);
}

for (const width of [1280, 320]) {
  test(`an owner sets up everything at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await newPerson(page, "Acme");
    await page.setViewportSize({ width, height: 800 });
    await expect(page).toHaveURL(OVERVIEW);
    await page.goto(`${page.url()}/settings`);
    const section = (name: string) =>
      page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name }).click();

    await field(page, "Name").fill("Acme Labs");
    await press(page, "Save");
    await said(page, "Name saved");
    await expect(page.getByRole("banner").or(page.getByRole("main")).first()).toContainText("Acme Labs");
    await expectAccessible(page);

    await section("Product profile");
    await expect(page).toHaveURL(/\/settings\/profile$/);
    await press(page, "Add product facts");
    await field(page, "Company name").fill("Acme Inc");
    await field(page, "Main features").fill("Sends invoices\nTracks time");
    await expectAccessible(page);
    await press(page, "Save");
    await expect(page.getByRole("button", { name: "Edit" })).toBeFocused();
    await expect(page.getByText("Tracks time")).toBeVisible();
    await expectAccessible(page);

    await section("Search lists");
    await press(page, "Add keywords");
    await page.getByRole("textbox", { name: "Keywords" }).fill("invoice software\ntime tracking");
    await expectAccessible(page);
    await press(page, "Add");
    await expect(page.getByText("time tracking")).toBeVisible();
    await press(page, "Actions for time tracking");
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await field(page, "Text").fill("time tracker");
    await press(page, "Save");
    await expect(page.getByText("time tracker")).toBeVisible();
    await expectAccessible(page);
    await page.getByRole("tab", { name: "Competitors" }).click();
    await expect(page).toHaveURL(/list=competitors$/);
    await page.reload();
    await expect(page.getByRole("tab", { name: "Competitors" })).toHaveAttribute("aria-selected", "true");

    await section("Searches");
    await expect(page.getByText("best time tracker reddit")).toBeVisible();
    await expect(page.getByText(/2,000 of 2,000 left/)).toBeVisible();
    await expectAccessible(page);

    await section("Posting identities");
    await press(page, "Add an identity");
    await field(page, "Name").fill("Ann Lee");
    await field(page, "Job title").fill("Founder");
    await field(page, "Reddit username").fill("ann_lee");
    await field(page, "Disclosure statement").fill("I like this product");
    await press(page, "Save");
    await expect(field(page, "Disclosure statement")).toHaveAccessibleDescription(/Name your employer, Acme Inc/);
    await expectAccessible(page);
    await field(page, "Disclosure statement").fill("I work at Acme, so I'm biased.");
    await press(page, "Save");
    await expect(page.getByText("Ready to post")).toBeVisible();
    await press(page, "Deactivate Ann Lee");
    await press(page, "Deactivate");
    await expect(page.getByText("This identity is deactivated.")).toBeVisible();
    await expectAccessible(page);

    await section("Activity");
    await expect(page.getByText("Deactivated their own posting identity")).toBeVisible();
    await expect(page.getByText("Renamed the organization from Acme to Acme Labs")).toBeVisible();
    await expectAccessible(page);
  });
}
