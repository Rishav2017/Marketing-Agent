import { expect } from "@playwright/test";
import { emailsTo, linkFor } from "./emails";
import {
  confirm,
  expectSignedIn,
  field,
  newAddress,
  newPerson,
  OVERVIEW,
  PASSWORD,
  signOut,
  submitSignIn,
  submitSignUp,
} from "./people";
import { test } from "./test";

const NEW_PASSWORD = "another long password";

test("sign up, confirm, sign out and sign in again", async ({ page }) => {
  const email = newAddress();
  await submitSignUp(page, email, "Łukasz & Sons");
  await confirm(page, await linkFor(email, "verify-email"));

  await expectSignedIn(page, email);
  await expect(page).toHaveURL(OVERVIEW);
  await expect(page.getByRole("banner")).toContainText("Łukasz & Sons");

  await signOut(page);
  await expect(page).toHaveURL("/sign-in");
  await submitSignIn(page, email);
  await expectSignedIn(page, email);
  await expect(page).toHaveURL(OVERVIEW);
});

test("the token in an email link leaves the address bar and history at once", async ({ page }) => {
  const email = newAddress();
  await submitSignUp(page, email);
  const link = await linkFor(email, "verify-email");
  const token = link.split("#token=")[1];
  const requests: string[] = [];
  const messages: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET") requests.push(JSON.stringify([request.url(), request.headers()]));
  });
  page.on("console", (message) => messages.push(message.text()));

  // Before the page's scripts have even loaded.
  await page.goto(link, { waitUntil: "commit" });
  await expect(page).toHaveURL("/verify-email");
  await field(page, "Password").fill("not the password");
  await page.getByRole("button", { name: "Confirm and sign in" }).click();
  await expect(page.getByRole("alert").first()).toContainText("does not work any more, or the password");

  expect(await page.evaluate(() => JSON.stringify([history.state, location.href]))).not.toContain(token);
  expect(await page.evaluate(() => "reachLinkToken" in window)).toBe(false);
  expect(requests.join()).not.toContain(token);
  expect(messages.join()).not.toContain(token);

  // Leaving and coming back does not bring it back either.
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/sign-in");
  await page.goBack();
  await expect(page).toHaveURL("/verify-email");

  await field(page, "Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Confirm and sign in" }).click();
  await expectSignedIn(page, email);
});

test("another link opened in the same tab is used", async ({ page }) => {
  const email = newAddress();
  await submitSignUp(page, email);
  const link = await linkFor(email, "verify-email");
  await page.goto("/verify-email#token=old");
  await expect(page.getByRole("button", { name: "Confirm and sign in" })).toBeVisible();

  await page.evaluate((address) => window.location.assign(address), link);
  await expect(page).toHaveURL("/verify-email");
  await field(page, "Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Confirm and sign in" }).click();
  await expectSignedIn(page, email);
});

test("signing up with a taken address looks the same and changes nothing", async ({
  page,
  browser,
}) => {
  const taken = await newPerson(page);
  const visitor = await (await browser.newContext()).newPage();

  const texts = [];
  for (const email of [newAddress(), taken]) {
    await submitSignUp(visitor, email);
    await visitor.getByRole("button", { name: "Send it again" }).click();
    await expect(visitor.getByRole("status").filter({ hasText: "on its way" })).toBeVisible();
    texts.push((await visitor.getByRole("main").innerText()).replace(email, "ADDRESS"));
  }
  expect(texts[1]).toBe(texts[0]);
  await expect.poll(async () => (await emailsTo(taken)).length).toBe(2);
  expect((await emailsTo(taken))[1].subject).toBe("Your Reach Copilot account");
});

test("an unconfirmed person can ask for a new link while signing in", async ({ page }) => {
  const email = newAddress();
  await submitSignUp(page, email);
  await linkFor(email, "verify-email");

  await page.goto("/sign-in");
  await submitSignIn(page, email);
  await expect(page.getByRole("alert").first()).toContainText(
    "Email or password is wrong, or the email address is not confirmed yet",
  );
  await page.getByRole("button", { name: "Send a new link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeFocused();

  await confirm(page, await linkFor(email, "verify-email", 2));
  await expectSignedIn(page, email);
});

test("a used confirmation link offers a new one", async ({ page, browser }) => {
  const email = await newPerson(page);
  const visitor = await (await browser.newContext()).newPage();
  await confirm(visitor, await linkFor(email, "verify-email"));
  await visitor.getByRole("button", { name: "Get a new link" }).click();

  await expect(visitor.getByRole("heading", { name: "Confirm your email" })).toBeFocused();
  await field(visitor, "Email").fill(email);
  await visitor.getByRole("button", { name: "Send a new link" }).click();
  await expect(visitor.getByRole("main")).toContainText(`If ${email} still needs to be confirmed`);
});

test("reset a forgotten password", async ({ page, browser }) => {
  const email = await newPerson(page);
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/sign-in");
  await visitor.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(visitor).toHaveURL("/reset-password");
  await field(visitor, "Email").fill(email);
  await visitor.getByRole("button", { name: "Send the link" }).click();
  await expect(visitor.getByRole("main")).toContainText(`If ${email} has an account`);

  const link = await linkFor(email, "reset-password", 2);
  await visitor.goto(link);
  await expect(visitor).toHaveURL("/reset-password");
  const password = field(visitor, "New password");
  await password.fill("too short");
  await visitor.getByRole("button", { name: "Change password" }).click();
  await expect(password).toHaveAccessibleDescription(/Use at least 12 characters/);
  await password.fill(email); // Only the backend knows this one is weak.
  await visitor.getByRole("button", { name: "Change password" }).click();
  await expect(password).toHaveAccessibleDescription(/must not be your email address/);
  await expect(password).toBeFocused();
  await password.fill(NEW_PASSWORD);
  await visitor.getByRole("button", { name: "Change password" }).click();

  await expect(visitor.getByText("Your password was changed.")).toBeVisible();
  await submitSignIn(visitor, email);
  await expect(visitor.getByRole("alert").first()).toContainText("Email or password is wrong");
  await submitSignIn(visitor, email, NEW_PASSWORD);
  await expectSignedIn(visitor, email);

  // The first browser was signed out by the reset.
  await page.reload();
  await expect(page).toHaveURL(/\/sign-in\?next=/);

  // The link works once.
  await visitor.goto(link);
  await field(visitor, "New password").fill(NEW_PASSWORD);
  await visitor.getByRole("button", { name: "Change password" }).click();
  await expect(visitor.getByRole("alert").first()).toContainText("This link does not work any more");
  await visitor.getByRole("button", { name: "Get a new link" }).click();
  await expect(visitor.getByRole("heading", { name: "Reset your password" })).toBeFocused();
});

test("nothing of one person is left for the next", async ({ page, context }) => {
  const first = await newPerson(page, "First Company");
  const otherTab = await context.newPage();
  await otherTab.goto("/");
  await expectSignedIn(otherTab, first);

  await signOut(page);
  await expect(page).toHaveURL("/sign-in");
  await expect(otherTab).toHaveURL(/\/sign-in/);
  await expect(otherTab.getByText("First Company")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText("First Company")).toHaveCount(0);
  await expect(page.getByText(first)).toHaveCount(0);

  const second = await newPerson(page, "Second Company");
  // The other tab still has the address of the first person's organization, but shows nothing of it.
  await expect(otherTab.getByRole("heading", { name: "This organization was not found" })).toBeVisible();
  await expect(otherTab.getByText("First Company")).toHaveCount(0);
  await otherTab.getByRole("link", { name: "Go to your organizations" }).click();
  await expectSignedIn(otherTab, second);
  await expect(otherTab.getByText("First Company")).toHaveCount(0);
});

test("signing out says so when it fails", async ({ page, context }) => {
  const email = await newPerson(page);
  await context.setOffline(true);
  await signOut(page);
  await expect(page.getByRole("region", { name: "Notifications" })).toContainText(
    "You are still signed in",
  );
  await context.setOffline(false);
  await page.reload();
  await expectSignedIn(page, email);
});

test("signing in leads only to pages of this site", async ({ page, context, baseURL }) => {
  const email = await newPerson(page);
  await expect(page).toHaveURL(OVERVIEW);
  const overview = page.url();

  // Signed-in people are sent on.
  await page.goto("/sign-up");
  await expect(page).toHaveURL(overview);
  await page.goto(`/sign-in?next=${encodeURIComponent(`${overview.slice(baseURL!.length)}?tab=team#top`)}`);
  await expect(page).toHaveURL(`${overview}?tab=team#top`);

  for (const next of ["//example.com", "/\\example.com", "/.//example.com", "https://example.com"]) {
    await context.clearCookies();
    await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
    await submitSignIn(page, email);
    await expectSignedIn(page, email);
    await expect(page).toHaveURL(overview);
  }

  await context.clearCookies();
  await page.goto(`/sign-in?next=${encodeURIComponent(`${overview.slice(baseURL!.length)}?tab=team`)}`);
  await submitSignIn(page, email);
  await expect(page).toHaveURL(`${overview}?tab=team`);
});
