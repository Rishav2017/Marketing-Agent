import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { field, newPerson, PASSWORD } from "./people";
import { emailsTo } from "./emails";
import { test } from "./test";

for (const width of [1280, 320]) {
  test(`an owner starts an export and deletes the organization at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    const email = await newPerson(page, "Acme");
    await page.setViewportSize({ width, height: 800 });
    const address = page.url();
    await page.goto(`${address}/settings/data`);

    // Accessibility is checked before the export starts, because the check waits for animations
    // to end, and the busy button's never does.
    await expect(page.getByRole("button", { name: "Export data" })).toBeVisible();
    await expectAccessible(page);

    await page.getByRole("button", { name: "Delete organization" }).click();
    await field(page, "Organization name").fill("Acm");
    await field(page, "Your password").fill("a wrong password");
    await page.getByRole("button", { name: "Delete for good" }).click();
    await expect(page.getByText("Type the name exactly as it is shown above.")).toBeVisible();
    await field(page, "Organization name").fill("Acme");
    await page.getByRole("button", { name: "Delete for good" }).click();
    await expect(page.getByText("This password is wrong.")).toBeVisible();
    await expectAccessible(page);
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("button", { name: "Export data" }).click();
    await expect(page.getByText("Collecting your data.")).toBeVisible();

    await page.getByRole("button", { name: "Delete organization" }).click();
    await field(page, "Organization name").fill("Acme");
    await field(page, "Your password").fill(PASSWORD);
    await page.getByRole("button", { name: "Delete for good" }).click();

    // Still signed in, without an organization.
    await expect(page).toHaveURL(/:\d+\/$/);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect
      .poll(async () => (await emailsTo(email)).at(-1)?.subject)
      .toBe("An organization was deleted from Reach Copilot");
    await page.goto(address);
    await expect(page.getByRole("link", { name: "Acme" })).toHaveCount(0);
  });
}
