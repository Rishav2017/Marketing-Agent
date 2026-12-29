import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { newPerson } from "./people";
import { test } from "./test";

test("move around the app and between organizations", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await newPerson(page, "First Company");
  const first = page.url();
  const answer = await page.request.post("/api/v1/organizations", {
    data: { name: "Second Company" },
    headers: { Origin: baseURL! },
  });
  expect(answer.status()).toBe(201);
  const second = `${baseURL}/organizations/${(await answer.json()).id}`;
  const top = page.getByRole("banner");
  const sidebar = page.getByRole("navigation", { name: "Main" });

  // With several organizations the start page lets them choose.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your organizations" })).toBeVisible();
  await page.getByRole("link", { name: "First Company" }).click();
  await expect(page).toHaveURL(first);
  await expect(sidebar.getByRole("link")).toHaveText([
    "Reach Copilot",
    "Overview",
    "Opportunities",
    "Ranking Threads",
    "Fresh Threads",
    "Reply Studio",
    "Knowledge Base",
    "Subreddit Rules",
    "Published Replies",
    "Analytics",
    "AI Visibility",
    "Team",
    "Integrations",
    "Settings",
  ]);
  await expect(sidebar.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await expectAccessible(page);

  // Switch with the keyboard alone.
  await top.getByRole("button", { name: "First Company, switch organization" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "First Company" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Second Company" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(second);
  await expect(top).toContainText("Second Company");
  await expect(top).not.toContainText("First Company");

  // The skip link comes first and leads past the menus.
  await page.reload();
  await expect(sidebar).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  // An address without a page keeps the menus.
  await page.goto(`${second}/no-such-page`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(sidebar).toBeVisible();
  await expect(page.getByRole("main")).toHaveCount(1);
  await page.getByRole("link", { name: "Go to the overview" }).click();
  await expect(page).toHaveURL(second);
  // The title arrives a moment after the page.
  await expect(page).toHaveTitle("Overview | Reach Copilot");

  // A collapsed sidebar is narrow from the first paint, before any script of the app runs.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeFocused();
  await expect(sidebar.getByRole("link", { name: "Settings" })).toBeVisible();
  expect((await sidebar.boundingBox())!.width).toBeLessThan(80);
  await expectAccessible(page);
  await page.route("**/_next/static/**/*.js", (route) => route.abort());
  await page.reload();
  expect((await top.boundingBox())!.x).toBe(64);
  await page.unroute("**/_next/static/**/*.js");
  await page.reload();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  expect((await top.boundingBox())!.x).toBe(240);

  // On a small screen the menu is a drawer.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(sidebar).toBeHidden();
  await expectAccessible(page);
  const openMenu = page.getByRole("button", { name: "Open menu" });
  await openMenu.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Reach Copilot" });
  await expect(drawer).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(openMenu).toBeFocused();
  await openMenu.click();
  await drawer.getByRole("link", { name: "Overview" }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(second);
});
