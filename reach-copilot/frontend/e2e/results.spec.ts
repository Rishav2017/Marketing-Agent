import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { newOwner, organizationPath } from "./organizations";
import { test } from "./test";

test("import leads from a file, then correct and remove one", async ({ page }) => {
  await newOwner(page);
  await page.goto(`${organizationPath(page)}/published/results`);
  await expect(page.getByText("No such leads yet")).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download the template" }).click();
  const template = await readFile(await (await download).path(), "utf8");
  const day = new Date().toISOString().slice(0, 10);
  const [header, example] = template.split("\r\n");
  const buffer = Buffer.from([header, `${day},leads,3,,own records`, example].join("\r\n"));
  const upload = async () => {
    await page.getByLabel("CSV file", { exact: true }).setInputFiles({ name: "leads.csv", mimeType: "text/csv", buffer });
    await page.getByRole("button", { name: "Check the file" }).click();
  };

  await upload();
  await expect(page.getByRole("heading", { name: "1 line to add" })).toBeVisible();
  await expect(page.getByText(/No published reply here/)).toBeVisible();
  await expectAccessible(page);
  if (process.env.SCREENSHOTS)
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/results-wide.png`, fullPage: true });
  await page.getByRole("button", { name: "Add 1 line" }).click();
  const recorded = page.getByRole("table", { name: "Recorded visits and leads" });
  await expect(recorded).toContainText("3 leads");
  await upload();
  await expect(page.getByRole("heading", { name: "Nothing new to add" })).toBeVisible();
  await expect(page.getByText("1 line already recorded.")).toBeVisible();

  await page.setViewportSize({ width: 320, height: 700 });
  await page.getByRole("button", { name: /^Correct leads/ }).click();
  await expectAccessible(page);
  await page.getByLabel("How many").fill("2");
  if (process.env.SCREENSHOTS)
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/results-dialog-320.png` });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(recorded).toContainText("2 leads");
  await expectAccessible(page);
  if (process.env.SCREENSHOTS)
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/results-320.png`, fullPage: true });

  await page.getByRole("button", { name: /^Remove leads/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("No such leads yet")).toBeVisible();
});
