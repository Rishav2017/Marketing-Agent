import { expect } from "@playwright/test";
import { field, newPerson } from "./people";
import { test } from "./test";

test("enter the profile by hand, be warned before leaving, and save it", async ({ page }) => {
  await newPerson(page);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  const overview = new URL(page.url()).pathname;
  await page.goto(`${overview}/setup`);

  await page.getByRole("button", { name: "Enter it by hand" }).click();
  await expect(page.getByRole("heading", { name: "Your profile" })).toBeFocused();
  await field(page, "Company name").fill("Acme Desk");
  await page.getByRole("button", { name: "Add core feature" }).click();
  await page.keyboard.type("Shared inbox");
  await page.getByRole("button", { name: "Add subreddit" }).click();
  await page.keyboard.type("r/SaaS");

  const question = page.waitForEvent("dialog");
  // Not page.reload(): that waits for a page that never comes when the person stays.
  await page.evaluate(() => void setTimeout(() => window.location.reload()));
  const dialog = await question;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(field(page, "Company name")).toHaveValue("Acme Desk");

  await page.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByRole("heading", { name: "Your profile is saved. What next?" })).toBeFocused();
  await expect(page.getByRole("link", { name: "Invite your team" })).toHaveAttribute(
    "href",
    `${overview}/team`,
  );

  await page.reload();
  await page.getByRole("button", { name: "Review and edit" }).click();
  await expect(field(page, "Company name")).toHaveValue("Acme Desk");
  await expect(field(page, "core feature 1")).toHaveValue("Shared inbox");
  await expect(page.getByText("1 already saved. They stay as they are.")).toBeVisible();
});
