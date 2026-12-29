import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { expectJobResult } from "./jobs";
import { newColleague, newOwner, openDemo, organizationPath } from "./organizations";
import { field, newPerson, OVERVIEW } from "./people";
import { test } from "./test";

test("from signing up to a profile read from the website and indexed knowledge", async ({ page }) => {
  await newPerson(page);
  await expect(page).toHaveURL(OVERVIEW);
  const organization = organizationPath(page);
  await page.goto(`${organization}/setup`);

  // The worker reports an address that cannot be read, and the person can try another.
  await field(page, "Website address").fill("no-such-site.test");
  await page.getByRole("button", { name: "Read my website" }).click();
  await expectJobResult(page.getByRole("alert").filter({ hasText: "could not be used" }));
  await field(page, "Website address").fill("acme.example");
  await page.getByRole("button", { name: "Try again" }).click();
  await expectJobResult(page.getByRole("heading", { name: "Check what we found" }));

  await page.getByText("Pages we read (2)").click();
  await expect(page.getByText("https://acme.example/pricing")).toBeVisible();
  await expect(field(page, "Company name")).toHaveValue("Sample text");
  await expect(page.getByText("Found on your website").first()).toBeVisible();
  await expectAccessible(page);
  await field(page, "Company name").fill("Acme Desk");
  await page.getByRole("button", { name: "Confirm and save" }).click();
  await expect(page.getByRole("heading", { name: "Your profile is saved. What next?" })).toBeFocused();

  await page.goto(`${organization}/settings/profile`);
  await expect(page.getByRole("main").getByText("Acme Desk", { exact: true })).toBeVisible();

  await page.goto(`${organization}/knowledge`);
  await page.getByRole("tab", { name: "Pasted text" }).click();
  await field(page, "Name").fill("Refund policy");
  await field(page, "Text").fill("Customers can ask for their money back within 30 days.");
  await page.getByRole("button", { name: "Add text" }).click();
  const source = page.getByRole("listitem").filter({ hasText: "Refund policy" });
  await expect(source).toBeVisible();
  await expectJobResult(source.getByText("Ready", { exact: true }));

  await field(page, "Question").fill("Can customers get their money back?");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("region", { name: "Results" })).toContainText("within 30 days");
  await expectAccessible(page);
});

test("a colleague's role decides what they may do with knowledge", async ({ page }) => {
  await newOwner(page);
  const colleague = await newColleague(page, "reviewer");

  await page.goto(`${organizationPath(page)}/knowledge`);
  await page.getByRole("tab", { name: "Website pages" }).click();
  await field(page, "Page addresses").fill("https://acme.example/pricing");
  await page.getByRole("button", { name: "Add pages" }).click();
  // The name comes from the page's title, once the worker has read it.
  await expectJobResult(page.getByRole("heading", { name: "Pricing", exact: true }));

  await colleague.page.goto(`${organizationPath(page)}/knowledge`);
  await expect(colleague.page.getByRole("heading", { name: "Pricing", exact: true })).toBeVisible();
  await expect(colleague.page.getByText("Only an Owner or a Researcher can change")).toBeVisible();
  await expect(colleague.page.getByRole("button", { name: "Add pages" })).toHaveCount(0);
});

test("the demo organization has knowledge to look at", async ({ page }) => {
  await openDemo(page, "researcher");
  await page.goto(`${organizationPath(page)}/knowledge`);
  await expect(page.getByRole("heading", { name: "[Demo] Pricing and trial" })).toBeVisible();
  await expect(page.getByText("Ready", { exact: true })).toHaveCount(3);
});
