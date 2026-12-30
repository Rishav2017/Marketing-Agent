import { expect, type BrowserContextOptions, type Page } from "@playwright/test";
import { expectAccessible } from "./accessible";
import { newOwner, openDemo, organizationPath } from "./organizations";
import { addressOf, organizationPages, publicPages } from "./pages";
import { newPerson, OVERVIEW } from "./people";
import { test as base } from "./test";

type Visitor = "nobody" | "demo" | "empty";
interface Account {
  start: string;
  storageState: Exclude<BrowserContextOptions["storageState"], string>;
}

/** Signs in once per worker instead of once per page. */
const test = base.extend<
  { visitor: Visitor; account: Account },
  { signIn: (visitor: Visitor) => Promise<Account> }
>({
  visitor: ["nobody", { option: true }],
  signIn: [
    async ({ browser }, provide, { project }) => {
      const known = new Map<Visitor, Promise<Account>>();
      async function open(visitor: Visitor): Promise<Account> {
        if (visitor === "nobody") return { start: "/", storageState: { cookies: [], origins: [] } };
        const context = await browser.newContext({ baseURL: project.use.baseURL });
        const page = await context.newPage();
        await (visitor === "demo" ? openDemo(page) : newPerson(page));
        await expect(page).toHaveURL(OVERVIEW);
        const account = { start: organizationPath(page), storageState: await context.storageState() };
        await context.close();
        return account;
      }
      await provide((visitor) => {
        const account = known.get(visitor) ?? open(visitor);
        known.set(visitor, account);
        return account;
      });
    },
    { scope: "worker" },
  ],
  account: async ({ signIn, visitor }, provide) => provide(await signIn(visitor)),
  storageState: async ({ account }, provide) => provide(account.storageState),
});

async function expectSettled(page: Page) {
  await expect(page.locator("h1").filter({ visible: true })).toHaveCount(1);
  await expect(page.locator(".animate-pulse").filter({ visible: true })).toHaveCount(0);
}

for (const visitor of ["nobody", "demo", "empty"] as const) {
  test.describe(`pages for ${visitor}`, () => {
    test.use({ visitor });
    for (const route of visitor === "nobody" ? publicPages : organizationPages) {
      test(`${route} (${visitor})`, async ({ page, account }) => {
        await page.goto(account.start);
        await page.goto(await addressOf(route, page));
        await expectSettled(page);
        expect(await page.title()).toMatch(/Reach Copilot/);
        await expectAccessible(page);
        // As wide as a 1280 pixel window at 200% zoom, and then at 400%.
        for (const width of [640, 320]) {
          await page.setViewportSize({ width, height: 640 });
          await expectAccessible(page);
        }
      });
    }
  });
}

test("the keyboard alone: skip link, page changes, dialogs and shortcuts", async ({ page }) => {
  await newOwner(page);
  await expectSettled(page);
  const main = page.getByRole("main");

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main).toBeFocused();

  // A followed link leads to the content of the new page, not back to the top.
  const team = page.getByRole("link", { name: "Team", exact: true });
  await team.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  await expect(main).toBeFocused();

  await page.keyboard.press("g");
  await page.keyboard.press("o");
  await expect(page).toHaveURL(/\/opportunities$/);
  await expect(main).toBeFocused();

  // A dialog starts at its first input and gives the focus back.
  const add = page.getByRole("button", { name: "Add a thread" });
  await add.focus();
  await page.keyboard.press("Enter");
  const link = page.getByRole("textbox", { name: "Link to the thread" });
  await expect(link).toBeFocused();
  await page.keyboard.type("g?");
  await expect(link).toHaveValue("g?");
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();

  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
