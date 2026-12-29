import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { linkFor } from "./emails";

export const PASSWORD = "correct horse battery";

export function newAddress() {
  return `${randomUUID()}@example.com`;
}

/**
 * An input of the page on screen. Next.js keeps the pages visited before it, hidden. Other
 * things can have the same label, such as the panel of the tab "Keywords".
 */
export function field(page: Page, label: string) {
  return page
    .getByLabel(label, { exact: true })
    .and(page.locator("input, textarea, [role=combobox]"))
    .filter({ visible: true });
}

export async function submitSignUp(page: Page, email: string, organization = "Acme") {
  await page.goto("/sign-up");
  await field(page, "Organization").fill(organization);
  await field(page, "Work email").fill(email);
  await field(page, "Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeFocused();
}

export async function submitSignIn(page: Page, email: string, password = PASSWORD) {
  await field(page, "Email").fill(email);
  await field(page, "Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function confirm(page: Page, link: string, password = PASSWORD) {
  await page.goto(link);
  await field(page, "Password").fill(password);
  await page.getByRole("button", { name: "Confirm and sign in" }).click();
}

/** For a person with one organization: they are inside it, under their own name. */
export async function expectSignedIn(page: Page, email: string) {
  await expect(page.getByRole("button", { name: `Your account, ${email}` })).toBeVisible();
}

/** The address every person with one organization is led to. */
export const OVERVIEW = /\/organizations\/[0-9a-f-]{36}$/;

export async function signOut(page: Page) {
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}

/** Signs up, confirms the address and ends up signed in to the organization. */
export async function newPerson(page: Page, organization = "Acme") {
  const email = newAddress();
  await submitSignUp(page, email, organization);
  await confirm(page, await linkFor(email, "verify-email"));
  await expectSignedIn(page, email);
  return email;
}
