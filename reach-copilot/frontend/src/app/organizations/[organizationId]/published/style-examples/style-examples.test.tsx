import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { StyleExamples } from "./style-examples";

const REVIEWER: Permission[] = ["view_work", "approve_drafts"];
const RULE = "A reply can be an example if it had at least 5 upvotes.";

const off = {
  id: "p1",
  thread_title: "Which help desk?",
  community: "saas",
  text: "Count your <b>tickets</b> first.",
  poster_name: "Mira",
  published_at: "2026-12-01T10:00:00Z",
  status_checked_at: "2026-12-18T10:00:00Z",
  upvotes: 12,
  upvotes_checked_at: "2026-12-18T10:00:00Z",
  example_since: null,
  why_not: null,
  in_use: false,
};
const on = { ...off, example_since: "2026-12-19T10:00:00Z", in_use: true };
const pageOf = (...items: object[]) => ({ rule: RULE, max_in_use: 3, items, total: items.length });

afterEach(() => vi.unstubAllGlobals());

it("shows the rule and lets a reviewer switch a reply on", async () => {
  let now: object = off;
  const calls = stubBackend({
    "GET /style-examples": () => pageOf(now),
    "PUT /style-examples/p1": () => (now = on),
  });
  renderInOrganization(<StyleExamples />, REVIEWER);
  expect(await screen.findByText(RULE)).toBeVisible();
  expect(screen.getByText("Count your <b>tickets</b> first.")).toBeVisible();
  expect(screen.getByText(/12 upvotes, seen on Dec 18, 2026/)).toBeVisible();
  expect(screen.getByText("Off")).toBeVisible();
  expect(screen.getByRole("link", { name: "Which help desk?" })).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/published/p1`,
  );
  const choice = screen.getByRole("checkbox", { name: "Use as a style example: Which help desk?" });
  expect(choice).not.toBeChecked();
  await expectNoAccessibilityProblems();

  await userEvent.click(choice);
  expect(await screen.findByText("Used by the AI")).toBeVisible();
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ on: true });
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
});

it("says why one that is on is not used", async () => {
  stubBackend({
    "GET /style-examples": () =>
      pageOf(
        { ...on, in_use: false, why_not: "It was not live when somebody last looked." },
        { ...on, id: "p2", thread_title: "Another", in_use: false },
      ),
  });
  renderInOrganization(<StyleExamples />, REVIEWER);
  const choices = await screen.findAllByRole("checkbox");
  const [removed, crowded] = choices.map((choice) => choice.closest("li"));
  expect(removed).toHaveTextContent("On, not used now");
  expect(removed).toHaveTextContent("It was not live when somebody last looked.");
  expect(crowded).toHaveTextContent("The AI gets only 3 examples, and others that are on come first.");
});

it("shows a refusal next to the choice", async () => {
  const message = "This cannot be an example, because it reads like an instruction to an AI.";
  stubBackend({
    "GET /style-examples": () => pageOf(off),
    "PUT /style-examples/p1": () => refusal(409, "reads_like_instructions", message),
  });
  renderInOrganization(<StyleExamples />, REVIEWER);
  await userEvent.click(await screen.findByRole("checkbox"));
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
});

it("lets others look but not choose", async () => {
  stubBackend({ "GET /style-examples": () => pageOf(off) });
  renderInOrganization(<StyleExamples />, ["view_work"]);
  expect(await screen.findByText("Off")).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("is closed to roles that may not see replies", () => {
  stubBackend({});
  renderInOrganization(<StyleExamples />, ["view_analytics"]);
  expect(screen.getByText("Your role cannot see replies")).toBeVisible();
});

it("explains an empty list, and offers another try after a failure", async () => {
  let answer: () => unknown = () => refusal(500, "internal_error", "Something went wrong.");
  stubBackend({ "GET /style-examples": () => answer() });
  renderInOrganization(<StyleExamples />, REVIEWER);
  const retry = await screen.findByRole("button", { name: "Try again" }, { timeout: 10_000 });
  answer = () => pageOf();
  await userEvent.click(retry);
  expect(await screen.findByText("No reply can be an example yet")).toBeVisible();
  expect(screen.getByText(RULE)).toBeVisible();
}, 15_000);
