import { expect, type Page } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { expectJobResult } from "./jobs";
import { newOwner, organizationPath } from "./organizations";
import { field } from "./people";
import { confirmRules, newPoster, newThread } from "./replies";
import { test } from "./test";

const POST = "Our support inbox is a mess every Monday. What should a team of six use?";

async function look(page: Page, name: string) {
  if (!process.env.SCREENSHOTS) return;
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${theme}.png` });
    await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}-${theme}-full.png`, fullPage: true });
  }
}

test("the thread stays in sight while a draft is edited, and no width loses the text", async ({ page }) => {
  test.setTimeout(180_000);
  await newOwner(page);
  await confirmRules(page, "sample");
  await newPoster(page);
  const thread = await newThread(page, "sample", `${POST}\n${"It gets worse every week.\n".repeat(60)}`);
  await page.goto(`${organizationPath(page)}/replies/${thread.id}`);
  await page.getByRole("button", { name: "Research and write two drafts" }).click();
  await expectJobResult(page.getByRole("button", { name: "Edit: Comparison" }));
  await expectJobResult(page.getByRole("button", { name: "Submit for approval: Comparison" }));

  // The right panel scrolls to the second draft, and the page and the thread stay where they are.
  await page.getByRole("button", { name: "Edit: Comparison" }).click();
  await field(page, "Reply").fill("Not saved yet");
  await expect(field(page, "Reply")).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Thread", exact: true })).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Research", exact: true })).toBeInViewport();
  for (const width of [1920, 1440, 1280, 1100, 640, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const panels = page.getByRole("region", { name: "Writing and approval" });
    await expect(panels).toHaveCount(width >= 1280 ? 1 : 0);
    if (width < 1024) await page.getByRole("tab", { name: "Comparison (not saved)" }).click();
    await expect(field(page, "Reply")).toHaveValue("Not saved yet");
    await expectAccessible(page);
    await look(page, `studio-${width}`);
  }
});
