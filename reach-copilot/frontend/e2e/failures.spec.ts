import { expect, type Page } from "@playwright/test";
import { expectJobResult } from "./jobs";
import { call, newColleague, newOwner, organizationPath } from "./organizations";
import { expectSignedIn, field, submitSignIn } from "./people";
import {
  confirmRules,
  DISCLOSURE,
  newPoster,
  newThread,
  read,
  send,
  standInForReddit,
} from "./replies";
import { test } from "./test";

const POST = "Our support inbox is a mess. What should a team of six use?";
// Long enough, plain, and without a claim about the product.
const OWN = `Give every message one owner first, because most slow answers come from two people who each think the other one replied. Then write short saved answers for the questions you get every week, and read them again once a month so that they stay right. Keep one quiet hour a day for the hard ones. A paid tool only helps after that, when nobody can say who has waited longest. Try it with plain email for two weeks and count how many messages are still open on Friday.`;
const NAMING = `${OWN}\n\n${DISCLOSURE}\n\nCompare Acme Desk with plain email before you pay for anything.`;

interface Refusal {
  error: { code: string };
}

interface Reply {
  drafts: { id: string; revision: { number: number; verification: object | null } }[];
}

interface Workflow {
  current: { id: string; status: string; blocked_by: { code: string }[] } | null;
  drafts: { draft_id: string; blocked_by: { code: string }[] }[];
}

/** Writes a person's own reply through the API and waits until it is checked. */
async function writeOwn(page: Page, reply: `/${string}`, text: string) {
  await call(page, `${reply}/drafts`, { text });
  await expect
    .poll(async () => (await read<Reply>(page, reply)).drafts[0].revision.verification, {
      timeout: 45_000,
    })
    .not.toBeNull();
}

async function submitOwn(page: Page, reply: `/${string}`) {
  const { drafts } = await read<Reply>(page, reply);
  const body = { draft_id: drafts[0].id, based_on: drafts[0].revision.number };
  return send(page, "POST", `${reply}/requests`, body);
}

async function refusal(answer: Awaited<ReturnType<typeof send>>) {
  return { status: answer.status(), code: ((await answer.json()) as Refusal).error.code };
}

const studioOf = (page: Page, thread: string) => `${organizationPath(page)}/replies/${thread}`;

test("while the AI or Google fails, the page says so and nothing unchecked goes on", async ({ page }) => {
  await newOwner(page);
  await confirmRules(page, "sample");

  // The words that make the AI of these tests fail. See scripts/e2e_ai.py.
  for (const failure of ["The AI is down.", "The AI talks nonsense."]) {
    const { id, reply } = await newThread(page, "sample", `${POST} ${failure}`);
    await page.goto(studioOf(page, id));
    await page.getByRole("button", { name: "Research and write two drafts" }).click();
    await expectJobResult(page.getByText("The AI did not give a usable answer. Please try again."));
    await expect(page.getByRole("button", { name: "Research and write two drafts" })).toBeEnabled();

    await page.getByRole("button", { name: "Write your own reply" }).click();
    await field(page, "Reply").fill(OWN);
    await page.getByRole("button", { name: "Save and check" }).click();
    await expectJobResult(page.getByText("Could not be checked", { exact: true }));
    await expect(page.getByRole("button", { name: "Submit for approval: Your own" })).toBeDisabled();
    expect(await refusal(await submitOwn(page, reply))).toEqual({ status: 409, code: "not_checked" });
  }

  const path = organizationPath(page);
  await call(page, `${path}/search-queries`, { items: ["what to use while google is down"] });
  await page.goto(`${path}/ranking`);
  await page.getByRole("button", { name: "Scan now" }).click();
  await expectJobResult(page.getByText(/^The last scan stopped early\. Google did not answer some/));
  // The other searches were still made.
  await expect(page.getByRole("link", { name: /^Sample thread 1:/ }).first()).toBeVisible();
});

test("a policy that forbids a reply, or an AI's reply, is kept to", async ({ page }) => {
  await newOwner(page);
  await confirmRules(page, "closed", "Companies may not reply here.");
  const closed = await newThread(page, "closed", POST);
  await page.goto(studioOf(page, closed.id));
  await expect(page.getByText("No reply can be written here")).toBeVisible();
  await expect(page.getByRole("button", { name: "Write your own reply" })).toHaveCount(0);
  const own = await send(page, "POST", `${closed.reply}/drafts`, { text: OWN });
  expect(own.status()).toBe(409);

  await confirmRules(page, "people", "Self-promotion is fine if you say so.\nNo AI posts.");
  const people = await newThread(page, "people", POST);
  await page.goto(studioOf(page, people.id));
  await expect(page.getByText("The AI cannot write drafts here")).toBeVisible();
  await page.getByRole("button", { name: "Research", exact: true }).click();
  await expectJobResult(page.getByRole("button", { name: "Prepare again" }));
  await expect(page.getByRole("button", { name: /^Edit: / })).toHaveCount(0);
  // The research is there, and a person may write.
  await expect(page.getByRole("button", { name: "Write your own reply" })).toBeVisible();
});

test("a blocked claim cannot be submitted, and a used-up plan stops only the AI", async ({ page }) => {
  await newOwner(page);
  await confirmRules(page, "sample");
  await newPoster(page);
  const { id, reply } = await newThread(page, "sample", POST);
  await page.goto(studioOf(page, id));

  // Research and drafts are two of the four in scripts/e2e_plans.toml.
  await page.getByRole("button", { name: "Research and write two drafts" }).click();
  await expectJobResult(page.getByText("Version 1 · Drafted by AI").first());
  const again = page.getByRole("button", { name: "Prepare again" });
  await again.click();
  await expectJobResult(page.getByText("Version 2 · Drafted by AI").first());
  await expect(again).toBeEnabled();
  await again.click();
  await expect(page.getByRole("alert").filter({ hasText: "plan" })).toBeVisible();
  expect(await refusal(await send(page, "POST", `${reply}/prepare`))).toEqual({
    status: 402,
    code: "plan_limit_reached",
  });

  await page.getByRole("button", { name: "Write your own reply" }).click();
  await field(page, "Reply").fill(`${NAMING} Acme Desk answers every customer by itself.`);
  await page.getByRole("button", { name: "Save and check" }).click();
  await expectJobResult(page.getByText("Claim without a source"));
  const submit = page.getByRole("button", { name: "Submit for approval: Your own" });
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "Edit: Your own" }).click();
  await field(page, "Reply").fill(OWN);
  await page.getByRole("button", { name: "Save and check" }).click();
  await expect(submit).toBeEnabled({ timeout: 45_000 });
});

test("two people, a late edit and the daily limit cannot slip a reply through", async ({ page, context }) => {
  test.setTimeout(120_000);
  await standInForReddit(context);
  await newOwner(page);
  await confirmRules(page, "sample");
  const poster_id = await newPoster(page);
  const { id, reply } = await newThread(page, "sample", POST);
  await send(page, "PATCH", reply, { poster_id });
  await writeOwn(page, reply, NAMING);
  const colleague = await newColleague(page, "reviewer");

  // Both write at once. The second one is told, and loses nothing.
  await page.goto(studioOf(page, id));
  await colleague.page.goto(studioOf(page, id));
  for (const person of [page, colleague.page]) {
    await person.getByRole("button", { name: "Edit: Your own" }).click();
  }
  await field(colleague.page, "Reply").fill(NAMING.replace("two weeks", "three weeks"));
  await colleague.page.getByRole("button", { name: "Save and check" }).click();
  await expect(colleague.page.getByText("Version 2 · Edited")).toBeVisible();
  await field(page, "Reply").fill(NAMING.replace("two weeks", "four weeks"));
  // Not click(): it would wait for a button that is off once the page has noticed by itself.
  await page.getByRole("button", { name: "Save and check" }).dispatchEvent("click");
  await expect(page.getByText(`${colleague.email} saved version 2 while you were writing.`)).toBeVisible();
  await expect(field(page, "Reply")).toHaveValue(/four weeks/);
  await page.getByRole("button", { name: "Keep my text" }).click();
  await page.getByRole("button", { name: "Save and check" }).click();
  await expect(page.getByText("Version 3 · Edited")).toBeVisible();

  const submit = page.getByRole("button", { name: "Submit for approval: Your own" });
  await expect(submit).toBeEnabled({ timeout: 45_000 });
  await submit.click();
  await expect(page.getByText("Waiting for approval")).toBeVisible();
  const { current } = await read<Workflow>(page, `${reply}/workflow`);
  const request = `${reply}/requests/${current!.id}` as const;
  const approvals = await Promise.all(
    [page, colleague.page].map((person) => send(person, "POST", `${request}/approve`)),
  );
  expect(approvals.map((answer) => answer.status()).sort()).toEqual([200, 409]);

  // Approved for Mira, so a reviewer cannot post it, whatever their page shows.
  await colleague.page.reload();
  await expect(colleague.page.getByText("Approved", { exact: true }).first()).toBeVisible();
  await expect(
    colleague.page.getByRole("button", { name: "Copy reply and open thread" }),
  ).toHaveCount(0);
  expect((await send(colleague.page, "POST", `${request}/open`)).status()).toBe(403);

  // An edit ends the approval, also for the person who still sees the button.
  await page.reload();
  const post = page.getByRole("button", { name: "Copy reply and open thread" });
  await expect(post).toBeEnabled();
  await colleague.page.getByRole("button", { name: "Edit: Your own" }).click();
  await field(colleague.page, "Reply").fill(NAMING.replace("two weeks", "five weeks"));
  await colleague.page.getByRole("button", { name: "Save and check" }).click();
  await expect(colleague.page.getByText("Version 4 · Edited")).toBeVisible();
  await post.click();
  await expect(page.getByText(/^The last submission ended/)).toBeVisible();
  expect(context.pages()).toHaveLength(1);

  // One reply that names the product a day. The first uses it up while it waits to be posted.
  await expect(submit).toBeEnabled({ timeout: 45_000 });
  await submit.click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(post).toBeVisible();
  const limit = await send(page, "PUT", `${organizationPath(page)}/reply-limit`, {
    daily_product_replies: 1,
  });
  expect(limit.ok()).toBe(true);
  const second = await newThread(page, "sample", POST);
  await send(page, "PATCH", second.reply, { poster_id });
  const other = OWN.split(" ").reverse().join(" ").replaceAll(".", "").toLowerCase();
  await writeOwn(
    page,
    second.reply,
    `${other}.\n\n${DISCLOSURE}\n\nCompare it with Acme Desk when you have the time.`,
  );
  await page.goto(studioOf(page, second.id));
  await submit.click();
  await expect(page.getByText("This cannot be approved now.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  const waiting = (await read<Workflow>(page, `${second.reply}/workflow`)).current!;
  expect(waiting.blocked_by.map(({ code }) => code)).toEqual(["daily_limit"]);
  const refused = await send(page, "POST", `${second.reply}/requests/${waiting.id}/approve`);
  expect(await refusal(refused)).toEqual({ status: 409, code: "daily_limit" });
});

test("work after the session ended is refused, and signing in leads back to it", async ({
  page,
  context,
}) => {
  const email = await newOwner(page);
  await confirmRules(page, "sample");
  const { id, reply } = await newThread(page, "sample", POST);
  const studio = studioOf(page, id);
  await page.goto(studio);
  await page.getByRole("button", { name: "Write your own reply" }).click();
  await field(page, "Reply").fill(OWN);

  // Ended on the server, as a new password does. The browser still has its cookie.
  const cookies = await context.cookies();
  expect((await send(page, "POST", "/auth/sign-out")).ok()).toBe(true);
  await context.addCookies(cookies);
  await page.getByRole("button", { name: "Save and check" }).click();

  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await submitSignIn(page, email);
  await expectSignedIn(page, email);
  await expect(page).toHaveURL(studio);
  expect((await read<Reply>(page, reply)).drafts).toEqual([]);
});
