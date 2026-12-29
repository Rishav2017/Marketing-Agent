import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { field, newAddress, PASSWORD, submitSignIn, submitSignUp } from "./people";
import { test } from "./test";

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 320, height: 640 },
]) {
  test(`every page is accessible at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Create an account" })).toBeVisible();
    await expectAccessible(page);

    for (const [path, button] of [
      ["/sign-in", "Sign in"],
      ["/sign-up", "Create account"],
      ["/verify-email", "Send a new link"],
      ["/verify-email#token=x", "Confirm and sign in"],
      ["/reset-password", "Send the link"],
      ["/reset-password#token=x", "Change password"],
    ]) {
      await page.goto("about:blank");
      await page.goto(path);
      await page.getByRole("button", { name: button }).click();
      await expect(page.locator("[aria-invalid=true]").first()).toBeFocused();
      await expectAccessible(page);
    }

    await page.goto("/sign-in");
    await submitSignIn(page, newAddress());
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expectAccessible(page);

    await submitSignUp(page, `${"long".repeat(12)}@example.com`);
    await page.getByRole("button", { name: "Send it again" }).click();
    await expect(page.getByRole("status").filter({ hasText: "on its way" })).toBeVisible();
    await expectAccessible(page);
  });
}

test("the backend's reasons are shown next to the inputs", async ({ page }) => {
  await page.goto("/sign-up");
  await field(page, "Organization").fill("Acme");
  const email = field(page, "Work email");
  await email.fill("ann@localhost");
  await field(page, "Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(email).toHaveAccessibleDescription(/valid email address/);
  await expect(email).toBeFocused();
  await expect(page.getByText("submitted values")).toHaveCount(0);
});

test("failures are explained, and trying again works", async ({ page, context }) => {
  const alert = page.getByRole("alert").first();
  await page.goto("/reset-password");
  await field(page, "Email").fill(newAddress());
  const send = page.getByRole("button", { name: "Send the link" });

  await context.setOffline(true);
  await send.click();
  await expect(alert).toContainText("Could not reach the server. Check your connection");
  await context.setOffline(false);

  const refusals = [
    { status: 429, code: "too_many_requests", retryAfter: "90", text: "Try again in 2 minutes." },
    { status: 503, code: "email_unavailable", retryAfter: "0", text: "We cannot send email at the moment" },
    { status: 500, code: "internal_error", retryAfter: "0", text: "Reference: request-1" },
  ];
  for (const { status, code, retryAfter, text } of refusals) {
    await page.route("**/api/v1/auth/reset-password/request", (route) =>
      route.fulfill({
        status,
        headers: { "Retry-After": retryAfter },
        json: { error: { code, message: "Refused.", request_id: "request-1" } },
      }),
    );
    await send.click();
    await expect(alert).toContainText(text);
    await page.unroute("**/api/v1/auth/reset-password/request");
  }

  await send.click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
});

test("the start page recovers when the account could not be loaded", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your account could not be loaded" })).toBeVisible({
    timeout: 15_000,
  });
  await page.unroute("**/api/v1/auth/me");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});

test("works with the keyboard and password managers", async ({ page }) => {
  await page.goto("/sign-in");
  const email = field(page, "Email");
  const password = field(page, "Password");
  await expect(email).toHaveAttribute("autocomplete", "username");
  await expect(password).toHaveAttribute("autocomplete", "current-password");

  await email.focus();
  await page.keyboard.type(newAddress());
  await page.keyboard.press("Tab");
  await page.keyboard.type("wrong password");
  await expect(password).toHaveAttribute("type", "password");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(password).toHaveAttribute("type", "text");
  await expect(page.getByRole("button", { name: "Hide password" })).toBeFocused();
  await password.press("Enter");
  await expect(page.getByRole("alert").first()).toContainText("Email or password is wrong");

  await page.goto("/sign-up");
  await expect(field(page, "Password")).toHaveAttribute(
    "autocomplete",
    "new-password",
  );
});

test("text filled in before the scripts load is kept", async ({ page }) => {
  let load = () => {};
  const ready = new Promise<void>((resolve) => (load = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await ready;
    await route.continue();
  });
  const email = newAddress();
  await page.goto("/sign-in", { waitUntil: "commit" });
  await field(page, "Email").fill(email);
  await field(page, "Password").fill("wrong password");
  load();
  await page.waitForLoadState("networkidle");

  await expect(field(page, "Email")).toHaveValue(email);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").first()).toContainText("Email or password is wrong");
});

test("a form sent before the scripts load keeps the password out of the address", async ({ page }) => {
  await page.route("**/_next/static/**/*.js", (route) => route.abort());
  await page.goto("/sign-in", { waitUntil: "commit" });
  await submitSignIn(page, newAddress(), "secret password");
  await page.waitForLoadState();
  expect(page.url()).not.toContain("secret");
});
