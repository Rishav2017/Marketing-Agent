import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { ReplyResults } from "./reply-results";
import { TaggedLink } from "./tagged-link";

const REPLY = "22222222-2222-4222-8222-222222222222";
const VISITS = {
  id: "r1",
  metric: "visits",
  published_reply_id: REPLY,
  happened_on: "2026-12-20",
  amount: 1200,
  source: "tagged_link",
  evidence: "tagged_link",
  label: "measured",
};
const PAGE = {
  totals: [
    { metric: "visits", label: "measured", amount: 1200 },
    { metric: "visits", label: "estimated", amount: 40 },
  ],
  campaign: "reddit-1abc",
  items: [VISITS],
  total: 1,
  page: 1,
  page_size: 25,
};
const EMPTY = { ...PAGE, totals: [], items: [], total: 0 };

afterEach(() => vi.unstubAllGlobals());

it("shows each label's sum apart, and no buttons to those who only read", async () => {
  const calls = stubBackend({ "GET /results": () => PAGE });
  renderInOrganization(<ReplyResults publishedReplyId={REPLY} />, ["view_analytics"]);
  expect(screen.getByRole("status")).toHaveTextContent("Loading visits and leads");

  const table = await screen.findByRole("table", { name: "Recorded visits and leads" });
  expect(within(table).getAllByRole("row")[1]).toHaveTextContent(
    "Dec 20, 20261,200 visitsMeasuredYour analytics counted the tagged linkImport, by link tag",
  );
  const totals = screen.getAllByRole("definition").map((one) => one.textContent);
  expect(totals).toEqual(["1,200Measured", "40Estimated", "None recorded"]);
  expect(screen.getByText("reddit-1abc")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(calls[0].query).toEqual({ published_reply_id: REPLY, page: "1" });
  await expectNoAccessibilityProblems();
});

it("adds a lead only with evidence for it", async () => {
  const user = userEvent.setup();
  let refuse = true;
  const calls = stubBackend({
    "GET /results": () => EMPTY,
    "POST /results": () =>
      refuse ? refusal(422, "invalid_day", "The date is before the reply was published.") : VISITS,
  });
  renderInOrganization(<ReplyResults publishedReplyId={REPLY} />, [
    "view_analytics",
    "publish_replies",
  ]);
  await user.click(await screen.findByRole("button", { name: "Add a number" }));
  await user.click(screen.getByRole("combobox", { name: "What" }));
  await user.click(await screen.findByRole("option", { name: "Leads" }));
  await user.click(screen.getByRole("combobox", { name: "How you know" }));
  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "Your analytics counted the tagged link",
    "The person said this reply brought them",
  ]);
  await user.click(options[1]);
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText(/Enter a whole number/)).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: "How many" }), "2");
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("The date is before the reply was published.")).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  refuse = false;
  await user.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /Add/ })).not.toBeInTheDocument());
  expect(calls.findLast(({ method }) => method === "POST")?.body).toMatchObject({
    metric: "leads",
    amount: 2,
    evidence: "told_us",
    published_reply_id: REPLY,
  });
});

it("corrects and removes a number", async () => {
  const user = userEvent.setup();
  let items = [VISITS];
  const calls = stubBackend({
    "GET /results": () => ({ ...PAGE, items, total: items.length }),
    "PUT /results/r1": () => ({ ...VISITS, amount: 9 }),
    "DELETE /results/r1": () => {
      items = [];
      return new Response(null, { status: 204 });
    },
  });
  renderInOrganization(<ReplyResults publishedReplyId={REPLY} />, [
    "view_analytics",
    "publish_replies",
  ]);
  await user.click(await screen.findByRole("button", { name: /^Correct visits/ }));
  const amount = screen.getByRole("textbox", { name: "How many" });
  expect(amount).toHaveValue("1200");
  await user.clear(amount);
  await user.type(amount, "9");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.some(({ method }) => method === "PUT")).toBe(true));
  expect(calls.find(({ method }) => method === "PUT")?.body).toMatchObject({ amount: 9 });

  await user.click(await screen.findByRole("button", { name: /^Remove visits/ }));
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  expect(await screen.findByText("No visits or leads yet")).toBeInTheDocument();
});

it("offers to try again after a failure", async () => {
  let broken = true;
  stubBackend({ "GET /results": () => (broken ? refusal(400, "bad", "It broke") : EMPTY) });
  renderInOrganization(<ReplyResults publishedReplyId={REPLY} />, ["view_analytics"]);
  expect(await screen.findByRole("alert")).toHaveTextContent("It broke.");
  broken = false;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No visits or leads yet")).toBeInTheDocument();
});

const OFFER = {
  allowed: true,
  reason: null,
  conditions: ["Only in the comments."],
  website: "acme.example",
  campaign: "reddit-1abc",
};

it("makes a tagged link, or says why not", async () => {
  const user = userEvent.setup();
  const url = "https://acme.example/a?utm_campaign=reddit-1abc";
  const answers = [refusal(422, "invalid_page", "Link to a page on acme.example."), { url }];
  stubBackend({
    "GET /threads/t1/tagged-link": () => OFFER,
    "POST /threads/t1/tagged-link": () => answers.shift(),
  });
  const { unmount } = renderInOrganization(<TaggedLink threadId="t1" />, ["edit_drafts"]);
  expect(await screen.findByText("Only in the comments.")).toBeInTheDocument();
  const page = screen.getByRole("textbox", { name: "Page to link to" });
  await user.type(page, "other.example");
  await user.click(screen.getByRole("button", { name: "Make the link" }));
  expect(await screen.findByText("Link to a page on acme.example.")).toBeInTheDocument();
  await user.clear(page);
  await user.type(page, "acme.example/a");
  await user.click(screen.getByRole("button", { name: "Make the link" }));
  expect(await screen.findByText(url)).toBeInTheDocument();
  await expectNoAccessibilityProblems();
  unmount();

  const reason = "Add your website in the settings first.";
  stubBackend({ "GET /threads/t1/tagged-link": () => ({ ...OFFER, allowed: false, reason }) });
  renderInOrganization(<TaggedLink threadId="t1" />, ["edit_drafts"]);
  expect(await screen.findByText(reason)).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});
