import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { field, newPerson } from "./people";
import { test } from "./test";

test("add a thread by link, paste its text, dismiss it and restore it on a small screen", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const toReddit: string[] = [];
  page.on("request", (request) => {
    if (/(^|\.)redd(it\.com|\.it)$/.test(new URL(request.url()).hostname)) toReddit.push(request.url());
  });
  await newPerson(page);
  await page.setViewportSize({ width: 320, height: 800 });
  const overview = new URL(page.url()).pathname;
  await page.goto(`${overview}/opportunities`);
  await expect(page.getByText("Nothing to answer yet")).toBeVisible();

  await page.getByRole("button", { name: "Add a thread" }).click();
  await field(page, "Link to the thread").fill("https://www.reddit.com/r/SaaS/comments/abc123/best_inbox/");
  await page.getByRole("button", { name: "Add thread", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Untitled thread in r/saas" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open on Reddit/ })).toHaveAttribute(
    "href",
    /^https:\/\/www\.reddit\.com\/.*abc123/,
  );

  await field(page, "Post").fill("Which inbox do you use? <b>Not bold</b>");
  await page.getByRole("button", { name: "Save text" }).click();
  await expect(page.getByRole("region", { name: "Post" })).toHaveText(
    "Which inbox do you use? <b>Not bold</b>",
  );
  await expect(page.getByText(/It is deleted automatically on/)).toBeVisible();
  await expectAccessible(page);

  const actions = page.getByRole("button", { name: /^Actions for/ }).filter({ visible: true });
  await actions.click();
  await page.getByRole("menuitem", { name: "Dismiss" }).click();
  await page.getByRole("button", { name: "Dismiss and delete text" }).click();
  await expect(page.getByText(/This thread was dismissed/)).toBeVisible();

  await page.goto(`${overview}/opportunities?show=all&status=dismissed`);
  await expect(page.getByText("1 thread", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await actions.click();
  await page.getByRole("menuitem", { name: "Restore" }).click();
  await expect(page.getByText("No thread matches")).toBeVisible();
  await page.goto(`${overview}/opportunities?show=all`);
  await expect(page.getByRole("link", { name: "Untitled thread in r/saas" })).toBeVisible();
  expect(toReddit).toEqual([]);
});
