import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { Identities } from "./identities";

// The signed-in person's id is "1".
function poster(changes = {}) {
  return {
    id: "p1",
    user_id: "1",
    name: "Ann Lee",
    job_title: "Founder",
    reddit_username: "ann_lee",
    disclosure: "I work at Acme, so I'm biased.",
    account: { age_days: 400, karma: 1200, entered_on: "2026-12-28" },
    active: true,
    problem: null,
    ...changes,
  };
}

const facts = Object.fromEntries(
  ["company_name", "product_name", "category", "description", "value_proposition"].map((name) => [name, null]),
);
const factLists = Object.fromEntries(
  ["core_features", "target_audience", "customer_problems", "use_cases", "differentiators", "public_pricing"].map(
    (name) => [name, []],
  ),
);
const product = () => ({ version: 0, updated_at: null, facts: { ...facts, ...factLists } });

it("lets a publisher add their own identity", async () => {
  const user = userEvent.setup();
  let refuse = true;
  let items: unknown[] = [];
  const calls = stubBackend({
    "GET /reply-limit": () => ({ daily_product_replies: 4, default: 3 }),
    "GET /product": product,
    "GET /posters": () => ({ items, total: items.length }),
    "POST /posters": () => {
      if (refuse) {
        return refusal(422, "validation_error", "Not valid.", [
          { field: "disclosure", message: "Name your employer, Acme, in the statement." },
        ]);
      }
      items = [poster()];
      return poster();
    },
  });
  renderInOrganization(<Identities />, ["view_work", "publish_replies"]);

  expect(screen.getByText(/Replies cannot mention your product until/)).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Add your identity" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
  expect(dialog.querySelector("input[type=password]")).toBeNull();
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Ann Lee");
  await user.type(screen.getByRole("textbox", { name: "Job title" }), "Founder");
  await user.type(screen.getByRole("textbox", { name: "Reddit username" }), "u/ann_lee");
  const disclosure = screen.getByRole("textbox", { name: "Disclosure statement" });
  await user.type(disclosure, "I work here");
  await user.type(screen.getByRole("textbox", { name: /Account age/ }), "400");
  await expectNoAccessibilityProblems(dialog);
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Name your employer, Acme/)).toBeInTheDocument();
  expect(disclosure).toHaveFocus();

  refuse = false;
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Ready to post")).toBeInTheDocument();
  expect(calls.filter(({ method }) => method === "POST").at(-1)?.body).toEqual({
    user_id: "1",
    name: "Ann Lee",
    job_title: "Founder",
    reddit_username: "u/ann_lee",
    disclosure: "I work here",
    account: { age_days: 400, karma: null },
  });
  // One identity each.
  expect(screen.queryByRole("button", { name: /^Add/ })).not.toBeInTheDocument();
}, 20_000);

it("shows why an identity cannot be used, and sends only what changed", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /reply-limit": () => ({ daily_product_replies: 4, default: 3 }),
    "GET /product": product,
    "GET /posters": () => ({
      items: [
        poster({
          user_id: "2",
          problem: { reason: "not_a_publisher", message: "Posting needs the publisher role." },
        }),
      ],
      total: 1,
    }),
    "PATCH /posters/p1": () => poster(),
  });
  renderInOrganization(<Identities />, ["view_work", "manage_team"]);

  expect(await screen.findByText("Posting needs the publisher role.")).toBeInTheDocument();
  expect(screen.getByText("Cannot post")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
  await user.click(screen.getByRole("button", { name: "Edit Ann Lee" }));
  // Age and karma belong to the person who posts.
  expect(screen.queryByRole("textbox", { name: /Karma/ })).not.toBeInTheDocument();
  const title = screen.getByRole("textbox", { name: "Job title" });
  await user.clear(title);
  await user.type(title, "Engineer");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Saved Ann Lee")).toBeInTheDocument();
  expect(calls.find(({ method }) => method === "PATCH")?.body).toEqual({ job_title: "Engineer" });
});

it("offers a manager the people who may post", async () => {
  const user = userEvent.setup();
  stubBackend({
    "GET /reply-limit": () => ({ daily_product_replies: 4, default: 3 }),
    "GET /product": product,
    "GET /posters": () => ({ items: [], total: 0 }),
    "GET /members": () => ({
      items: [
        { user_id: "1", name: "ann@example.com", roles: ["admin"] },
        { user_id: "2", name: "bo@example.com", roles: ["publisher"] },
      ],
      total: 2,
    }),
  });
  renderInOrganization(<Identities />, ["view_work", "manage_team"]);
  await user.click(await screen.findByRole("button", { name: "Add an identity" }));
  await user.click(screen.getByRole("combobox", { name: "Who will post" }));
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
    "bo@example.com",
  ]);
});

it("asks before deactivating, and only managers can undo it", async () => {
  const user = userEvent.setup();
  let current = poster();
  const calls = stubBackend({
    "GET /reply-limit": () => ({ daily_product_replies: 4, default: 3 }),
    "GET /posters": () => ({ items: [current], total: 1 }),
    "POST /posters/p1/deactivate": () => {
      current = poster({
        active: false,
        problem: { reason: "deactivated", message: "This identity is deactivated." },
      });
      return current;
    },
  });
  renderInOrganization(<Identities />, ["view_work", "publish_replies"]);
  await user.click(await screen.findByRole("button", { name: "Deactivate Ann Lee" }));
  expect(calls.some(({ method }) => method === "POST")).toBe(false);
  expect(screen.getByRole("dialog")).toHaveTextContent("Only an owner or admin can do that.");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Deactivate" }));
  expect(await screen.findByText("Deactivated")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Activate/ })).not.toBeInTheDocument();
});

it("is closed to other roles", () => {
  renderInOrganization(<Identities />, ["view_work"]);
  expect(screen.getByText("Your role does not include this")).toBeInTheDocument();
});

it("changes the daily limit, and not one that someone else just changed", async () => {
  const user = userEvent.setup();
  let saved = { daily_product_replies: 4, default: 3 };
  const calls = stubBackend({
    "GET /posters": () => ({ items: [poster()], total: 1 }),
    "GET /reply-limit": () => saved,
    "PUT /reply-limit": ({ body }) => {
      const sent = body as { daily_product_replies: number; based_on: number };
      if (sent.based_on !== saved.daily_product_replies) {
        return refusal(409, "limit_changed", "Someone else changed the limit.");
      }
      saved = { ...saved, daily_product_replies: sent.daily_product_replies };
      return saved;
    },
  });
  renderInOrganization(<Identities />, ["view_work", "manage_team", "manage_limits"]);

  const limit = await screen.findByRole("textbox", { name: "Replies a day for each person" });
  expect(limit).toHaveValue("4");
  expect(limit).toHaveAccessibleDescription(/Default: 3\./);
  await expectNoAccessibilityProblems();
  const save = screen.getByRole("button", { name: "Save limit" });
  await user.clear(limit);
  await user.type(limit, "21");
  await user.click(save);
  expect(await screen.findByText("Enter a whole number from 0 to 20.")).toBeInTheDocument();
  expect(calls.some(({ method }) => method === "PUT")).toBe(false);

  await user.clear(limit);
  await user.type(limit, "2");
  await user.click(save);
  expect(await screen.findByText("Daily limit saved")).toBeInTheDocument();
  expect(calls.at(-1)?.body).toEqual({ daily_product_replies: 2, based_on: 4 });

  saved = { ...saved, daily_product_replies: 9 };
  await user.clear(limit);
  await user.type(limit, "5");
  await user.click(save);
  expect(await screen.findByText("Someone else changed the limit.")).toBeInTheDocument();
  expect(limit).toHaveValue("5");
  await user.click(screen.getByRole("button", { name: "Drop my change and load the latest" }));
  await waitFor(() => expect(limit).toHaveValue("9"));
});

it("shows a publisher the daily limit without a form", async () => {
  stubBackend({
    "GET /posters": () => ({ items: [poster()], total: 1 }),
    "GET /reply-limit": () => ({ daily_product_replies: 4, default: 3 }),
  });
  renderInOrganization(<Identities />, ["view_work", "publish_replies"]);
  expect(await screen.findByText(/^4 a day for each person/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save limit" })).not.toBeInTheDocument();
});
