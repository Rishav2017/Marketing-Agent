import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { openDemo, organizationPath } from "./organizations";
import { test } from "./test";

test("read the figures, change the period and download them", async ({ page }) => {
  test.setTimeout(120_000);
  const shot = async (name: string) => {
    if (process.env.SCREENSHOTS)
      await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true });
  };
  await openDemo(page, "analyst");
  await page.goto(`${organizationPath(page)}/analytics`);
  const survival = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Reply survival" }) });
  await expect(survival).toContainText("2 of 2");
  await expect(survival).toContainText("Never checked: 1 of 3 replies.");
  await expect(page.getByRole("slider")).toBeVisible();
  const table = page.getByRole("table", { name: "Figures by subreddit" });
  await expect(table).toBeVisible();
  await survival.getByText("What this means").click();
  await expect(survival).toContainText("We never look ourselves.");
  await expectAccessible(page);
  await shot("analytics-wide");

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download CSV" }).click();
  const file = await readFile(await (await download).path(), "utf8");
  expect(file).toMatch(/Total,,.*,Reply survival,estimated,told by people,1\.0,2,2,1,/);

  await page.setViewportSize({ width: 320, height: 800 });
  await page.getByRole("combobox", { name: "Period" }).click();
  await page.getByRole("option", { name: "Last 7 days" }).click();
  await expect(page).toHaveURL(/days=7/);
  await expect(survival).toContainText("No data.");
  await page.getByRole("combobox", { name: "Period" }).click();
  await page.getByRole("option", { name: "Choose days" }).click();
  await expect(page.getByLabel("First day")).toBeVisible();
  await expectAccessible(page);
  await shot("analytics-320");
});
