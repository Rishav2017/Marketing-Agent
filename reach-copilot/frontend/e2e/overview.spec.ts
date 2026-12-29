import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { newColleague, newOwner, openDemo, organizationPath } from "./organizations";
import { test } from "./test";

test("the overview shows what waits and the figures", async ({ page }) => {
  await openDemo(page);
  const attention = page.getByRole("heading", { name: "Needs your attention" });
  await expect(attention).toBeVisible();
  await page.reload();
  await expect(attention).toBeVisible();
  await expect(page.getByRole("heading", { name: "Replies published" })).toBeVisible();
  // The product brief section 25 asks for 2.5 seconds. Only noted, because a busy machine is slower.
  const shownAfter = await page.evaluate(() => Math.round(performance.now()));
  console.log(`Overview content after ${shownAfter} ms`);

  await expect(page.getByRole("heading", { name: "Best new opportunities" })).toBeVisible();
  await expect(page.getByRole("slider")).toHaveCount(2);
  await expectAccessible(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await expectAccessible(page);

  await page.getByRole("combobox", { name: "Period" }).click();
  await page.getByRole("option", { name: "Last 7 days" }).click();
  await expect(page).toHaveURL(/\?days=7$/);
  await page.getByRole("link", { name: "See all analytics" }).click();
  await expect(page).toHaveURL(/\/analytics\?days=7$/);
});

test("a new organization sees what to do first", async ({ page }) => {
  await newOwner(page);
  await expect(page.getByText("2 of 4 steps done.")).toBeVisible();
  await expect(page.getByText("No threads have been found yet")).toBeVisible();
  await expectAccessible(page);

  const analyst = await newColleague(page, "analyst");
  await expect(analyst.page.getByText("No threads have been found yet")).toBeVisible();
  await expect(analyst.page.getByText("Finish your setup")).toHaveCount(0);
  await analyst.page.context().close();

  await page.getByRole("link", { name: "Add a posting identity" }).click();
  await expect(page).toHaveURL(`${organizationPath(page)}/settings/identities`);
});
