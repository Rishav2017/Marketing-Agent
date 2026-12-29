import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { openDemo, organizationPath } from "./organizations";
import { test } from "./test";

test("find a published reply, its history, the form for a new check and the style examples", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const shot = async (name: string) => {
    if (process.env.SCREENSHOTS)
      await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true });
  };
  await openDemo(page, "publisher");
  await page.goto(`${organizationPath(page)}/published`);
  await expect(page.getByText("3 replies", { exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: /Locked/ })).toBeVisible();
  await expectAccessible(page);
  await shot("published-wide");

  await page.getByRole("searchbox", { name: "Search" }).fill("team of five");
  await expect(page.getByText("1 reply", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/q=team\+of\+five/);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expectAccessible(page);
  await shot("published-320");

  await page.getByRole("link", { name: /shared inbox for a team of five/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("team of five");
  await expect(page.getByRole("table", { name: "Check history" }).getByRole("row")).toHaveCount(4);
  await expectAccessible(page);
  await shot("published-one-320");
  await page.getByRole("button", { name: "Update status" }).click();
  await expect(page.getByRole("dialog", { name: "Update status" })).toBeVisible();
  await expectAccessible(page);
  await shot("published-form-320");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expectAccessible(page);
  await shot("published-one-dark");

  await page.goto(`${organizationPath(page)}/published/style-examples`);
  await expect(page.getByRole("link", { name: /shared inbox for a team of five/ })).toBeVisible();
  await expect(page.getByText("Used by the AI", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await shot("style-examples-dark");
  await page.setViewportSize({ width: 320, height: 800 });
  await expectAccessible(page);
  await shot("style-examples-320");
});
