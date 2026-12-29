import { expect } from "@playwright/test";
import { linkFor } from "./emails";
import { confirm, field, newAddress, newPerson, OVERVIEW, PASSWORD } from "./people";
import { test } from "./test";

test("invite someone, who signs up through the link, joins and appears in the team", async ({
  page,
  browser,
}) => {
  await newPerson(page, "Inviting Company");
  await expect(page).toHaveURL(OVERVIEW);
  const organization = new URL(page.url()).pathname;
  await page.goto(`${organization}/team`);

  const email = newAddress();
  await page.getByRole("button", { name: "Invite someone" }).click();
  await field(page, "Email").fill(email);
  await page.getByRole("checkbox", { name: "Reviewer" }).click();
  await page.getByRole("checkbox", { name: "Publisher" }).click();
  await page.getByRole("button", { name: "Send invitation" }).click();
  const invitations = page.locator("section").filter({ hasText: "Open invitations" });
  await expect(invitations.getByRole("listitem").filter({ hasText: email })).toBeVisible();

  // The inviter opens the link by mistake, and is told whose it is not.
  const link = await linkFor(email, "invitation");
  const token = link.split("#token=")[1];
  const inviterTab = await page.context().newPage();
  await inviterTab.goto(link);
  await expect(
    inviterTab.getByRole("heading", { name: "This invitation does not work for you" }),
  ).toBeVisible();
  await inviterTab.close();

  const visitor = await (await browser.newContext()).newPage();
  const addresses: string[] = [];
  visitor.on("request", (request) => {
    addresses.push(JSON.stringify([request.url(), request.headers()]));
  });
  await visitor.goto(link, { waitUntil: "commit" });
  await expect(visitor).toHaveURL("/invitation");
  await visitor.getByRole("link", { name: "Create an account" }).click();
  await expect(visitor).toHaveURL("/sign-up");
  await expect(field(visitor, "Organization")).toHaveCount(0);
  await field(visitor, "Work email").fill(email);
  await field(visitor, "Password").fill(PASSWORD);
  await visitor.getByRole("button", { name: "Create account" }).click();
  await expect(visitor.getByRole("heading", { name: "Check your email" })).toBeFocused();

  // The confirmation link opens in another tab. The first one goes back to the invitation.
  const confirmationTab = await visitor.context().newPage();
  await confirm(confirmationTab, await linkFor(email, "verify-email", 2));
  await expect(visitor.getByRole("heading", { name: "Join Inviting Company" })).toBeVisible();
  await expect(visitor).toHaveURL("/invitation");
  await visitor.getByRole("button", { name: "Join the organization" }).click();
  await expect(visitor).toHaveURL(organization);
  await expect(visitor.getByRole("heading", { name: "Overview" })).toBeVisible();

  expect(await visitor.evaluate(() => sessionStorage.length)).toBe(0);
  expect(await visitor.evaluate(() => JSON.stringify([history.state, location.href]))).not.toContain(token);
  expect(addresses.join()).not.toContain(token);

  await page.reload();
  const members = page.locator("section").filter({ hasText: "Members" });
  const joined = members.getByRole("listitem").filter({ hasText: email });
  await expect(joined).toContainText("Reviewer");
  await expect(joined).toContainText("Publisher");
  await expect(page.getByText("No open invitations")).toBeVisible();

  // The new member sees the team, but cannot change it.
  await visitor.goto(`${organization}/team`);
  await expect(visitor.getByText(`${email} (you)`)).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Invite someone" })).toHaveCount(0);
});
