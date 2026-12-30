import { expect } from "@playwright/test";
import { test } from "./test";

test("pages work under their content policy, which blocks inserted scripts", async ({ page }) => {
  const refused: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) refused.push(message.text());
  });

  const answer = await page.goto("/sign-in");
  expect(answer?.headers()).toMatchObject({
    "content-security-policy": expect.not.stringMatching(/script-src [^;]*unsafe/),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "same-origin",
  });
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/sign-up/);
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(refused).toEqual([]);

  const ran = await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.inserted = true";
    document.head.append(script);
    return "inserted" in window;
  });
  expect(ran).toBe(false);
  expect(refused).toHaveLength(1);
});

test("the API answers through the frontend, with the same headers", async ({ request }) => {
  const answer = await request.get("/api/v1/auth/me");
  expect(answer.status()).toBe(401);
  expect(answer.headers()["x-content-type-options"]).toBe("nosniff");
});
