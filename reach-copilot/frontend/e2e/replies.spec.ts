import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { field, newPerson, OVERVIEW } from "./people";
import { test } from "./test";

test("open a thread's reply, see what is missing and add its text", async ({ page }) => {
  await newPerson(page);
  await expect(page).toHaveURL(OVERVIEW);
  const overview = new URL(page.url()).pathname;
  const threadId = await page.evaluate(async (organization) => {
    const answer = await fetch(`/api/v1${organization}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://www.reddit.com/r/SaaS/comments/demo0e2e01/" }),
    });
    return ((await answer.json()) as { id: string }).id;
  }, overview);

  await page.goto(`${overview}/replies/${threadId}`);
  await expect(page.getByText("Missing before work can start")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the rules of r/saas" })).toHaveAttribute(
    "href",
    `${overview}/policies/saas`,
  );
  await expectAccessible(page);

  await field(page, "Text of the post").fill("Which help desk suits a team of five?");
  const question = page.waitForEvent("dialog");
  const click = page.getByRole("link", { name: "Reply Studio" }).first().click();
  await (await question).dismiss();
  await click;
  await expect(field(page, "Text of the post")).toHaveValue("Which help desk suits a team of five?");

  await page.getByRole("button", { name: "Save the text" }).click();
  await expect(page.getByRole("region", { name: "Original post" })).toHaveText(
    "Which help desk suits a team of five?",
  );
  await page.setViewportSize({ width: 320, height: 700 });
  await expectAccessible(page);

  await page.goto(`${overview}/replies`);
  await page.getByRole("link", { name: /demo0e2e01/ }).click();
  await expect(page.getByRole("region", { name: "Original post" })).toBeVisible();
});
