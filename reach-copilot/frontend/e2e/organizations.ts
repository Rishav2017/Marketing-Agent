import { expect, type Page } from "@playwright/test";
import { linkFor } from "./emails";
import { confirm, expectSignedIn, newAddress, newPerson, OVERVIEW, PASSWORD, submitSignIn } from "./people";

export type Role = "owner" | "admin" | "researcher" | "reviewer" | "publisher" | "analyst";

/** Arranges data as the person signed in on the page: `call(page, "/keywords", { items: [] })`. */
export async function call(page: Page, path: `/${string}`, data: object) {
  const { origin } = new URL(page.url());
  const answer = await page.request.post(`${origin}/api/v1${path}`, {
    data,
    headers: { Origin: origin },
  });
  expect(answer.ok(), `${path}: ${await answer.text()}`).toBe(true);
  return answer;
}

/** The API path of the organization on the page. */
export function organizationPath(page: Page) {
  const id = new URL(page.url()).pathname.match(/^\/organizations\/[0-9a-f-]{36}/);
  if (!id) throw new Error(`${page.url()} is not a page of an organization`);
  return id[0] as `/${string}`;
}

/** A new owner on the overview of their own organization, which has a confirmed profile. */
export async function newOwner(page: Page, organization = "Acme") {
  const email = await newPerson(page, organization);
  await expect(page).toHaveURL(OVERVIEW);
  const typed = (text: string) => ({ text, origin: "user" });
  await call(page, `${organizationPath(page)}/profile-confirmation`, {
    version: 0,
    website_url: "https://acme.example",
    product: {
      company_name: typed(organization),
      product_name: typed("Acme Desk"),
      description: typed("A shared inbox for small support teams."),
      core_features: [typed("Assign every email to one person")],
    },
    competitors: [typed("Rival Desk")],
    keywords: [typed("shared inbox")],
    search_queries: [typed("best shared inbox for a small team")],
    subreddits: [typed("sample")],
  });
  await page.reload();
  return email;
}

/**
 * A second person who accepts an invitation from the owner on the page. They get a browser of
 * their own, which starts on the overview of the same organization.
 */
export async function newColleague(owner: Page, ...roles: Role[]) {
  const context = await owner.context().browser()!.newContext();
  const page = await context.newPage();
  const email = newAddress();
  await page.goto("/sign-up");
  await call(page, "/auth/sign-up", { email, password: PASSWORD });
  await confirm(page, await linkFor(email, "verify-email"));
  await expectNoOrganization(page);

  await call(owner, `${organizationPath(owner)}/invitations`, { email, roles });
  const link = await linkFor(email, "invitation", 2);
  await call(page, "/invitations/accept", { token: link.split("#token=")[1] });
  await page.goto(organizationPath(owner));
  await expectSignedIn(page, email);
  return { page, email };
}

function expectNoOrganization(page: Page) {
  return expect(page.getByRole("heading", { name: "You are not in an organization" })).toBeVisible();
}

/**
 * Opens the demo organization, which has data in every area (src/reach_copilot/demo). All tests
 * share it, at the same time. Only look at it. To change something, use newOwner.
 */
export async function openDemo(page: Page, role: Role = "owner") {
  const email = `demo-${role}@example.com`;
  await page.goto("/sign-in");
  await submitSignIn(page, email);
  await expectSignedIn(page, email);
  await expect(page).toHaveURL(OVERVIEW);
}
