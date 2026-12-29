import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { Usage } from "./usage";

const free = { estimated_cost_usd: "0", unknown_cost: 0 };
const EMPTY = {
  month: "2026-12",
  resets_at: "2027-01-01T00:00:00Z",
  plan: { code: "starter", name: "Starter" },
  limits: [
    { meter: "searches", label: "Google searches", used: 0, limit: 2000, monthly: true },
    { meter: "drafts", label: "Drafts", used: 170, limit: 200, monthly: true },
    { meter: "members", label: "Team members", used: 3, limit: 3, monthly: false },
    { meter: "knowledge_bytes", label: "Storage", used: 1500000, limit: 2e8, monthly: false },
  ],
  active_members: 2,
  total: free,
  by_day: [],
  by_operation: [],
};
const operation = { purpose: null, failed: 0, input_tokens: 0, output_tokens: 0 };
const USED = {
  ...EMPTY,
  total: { estimated_cost_usd: "1.25", unknown_cost: 3 },
  by_day: [
    {
      day: "2026-12-28",
      searches: 3,
      ai_analyses: 2,
      drafts: 0,
      visibility_checks: 0,
      estimated_cost_usd: "0.0004",
      unknown_cost: 0,
    },
  ],
  by_operation: [
    {
      ...operation,
      operation: "ai",
      purpose: "scoring",
      model: "claude-opus-5-6",
      count: 2,
      input_tokens: 12345,
      estimated_cost_usd: "1.25",
      unknown_cost: 0,
    },
    { ...operation, operation: "search", model: "serper", count: 3, estimated_cost_usd: "0", unknown_cost: 3 },
  ],
};

function answer(...answers: [number, unknown][]) {
  const fetch = vi.fn();
  for (const [status, body] of answers) {
    fetch.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  }
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it("shows usage against the limits, and says what is near or full", async () => {
  const fetch = answer([200, EMPTY]);
  renderInOrganization(<Usage />, ["manage_limits"]);
  expect(screen.getByRole("status")).toHaveTextContent("Loading usage");

  expect(await screen.findByRole("heading", { name: "Starter plan" })).toBeInTheDocument();
  expect(fetch.mock.calls[0][0]).toBe(`/api/v1/organizations/${ORGANIZATION_ID}/usage`);
  expect(screen.getByRole("meter", { name: "Drafts" })).toHaveAttribute(
    "aria-valuetext",
    "170 of 200 this month",
  );
  expect(screen.getByText("Almost used up")).toBeInTheDocument();
  expect(screen.getByText("Limit reached")).toBeInTheDocument();
  expect(screen.getByText("1.5 MB of 200 MB")).toBeInTheDocument();
  expect(screen.getByText(/start again on January 1/)).toBeInTheDocument();
  expect(screen.getByText("Nothing used yet this month")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("never shows an unknown or a tiny cost as zero", async () => {
  answer([200, USED]);
  renderInOrganization(<Usage />, ["manage_limits"]);

  const operations = await screen.findByRole("table", { name: "Usage by operation" });
  const [, scoring, search] = within(operations).getAllByRole("row");
  expect(scoring).toHaveTextContent("Scoring threadsclaude-opus-5-62012,3450$1.25");
  expect(search).toHaveTextContent("Unknown");
  expect(screen.getByRole("table", { name: "Usage by day" })).toHaveTextContent(
    "Dec 283200under $0.01",
  );
  expect(screen.getByText("$1.25 + unknown")).toBeInTheDocument();
  expect(screen.getByText(/cost of 3 operations is unknown/)).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("offers to try again after a failure", async () => {
  const refused = { error: { code: "bad", message: "It broke", request_id: "req-1" } };
  answer([400, refused], [200, EMPTY]);
  renderInOrganization(<Usage />, ["manage_limits"]);

  expect(await screen.findByRole("alert")).toHaveTextContent("It broke.");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByRole("heading", { name: "Starter plan" })).toBeInTheDocument();
});

it("asks for nothing without the permission", () => {
  const fetch = answer();
  renderInOrganization(<Usage />, ["view_analytics"]);

  expect(screen.getByText("You cannot see usage")).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

const PLAN = {
  code: "starter",
  name: "Starter",
  prices: [
    { country: null, currency: "USD", per_month: "12.5" },
    { country: "IN", currency: "INR", per_month: "450" },
  ],
  limits: [
    { meter: "drafts", label: "Drafts", limit: 200, monthly: true },
    { meter: "knowledge_bytes", label: "Storage", limit: 2e8, monthly: false },
  ],
  contact_email: "plans@example.com" as string | null,
};
const usageAnswers = (plan: () => unknown) => ({ "GET /usage": () => EMPTY, "GET /usage/plan": plan });

it("shows an owner the plan with its prices and limits, and no way to pay", async () => {
  stubBackend(usageAnswers(() => PLAN));
  renderInOrganization(<Usage />, ["manage_limits", "manage_billing"]);

  const card = (await screen.findByRole("heading", { name: "Your plan" })).closest("section")!;
  expect(await within(card).findByText("$12.50")).toBeInTheDocument();
  expect(card).toHaveTextContent("In India: ₹450 a month");
  expect(card).toHaveTextContent("Drafts200 a month");
  expect(card).toHaveTextContent("Storage200 MB");
  expect(card).toHaveTextContent("the app does not charge you");
  expect(within(card).getByRole("link", { name: "plans@example.com" })).toHaveAttribute(
    "href",
    "mailto:plans@example.com",
  );
  expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  await screen.findByRole("heading", { name: "Starter plan" });
  await expectNoAccessibilityProblems();
});

it("shows usage even if the plan cannot be loaded, and works without an address", async () => {
  let broken = true;
  stubBackend(
    usageAnswers(() => (broken ? refusal(422, "bad", "It broke") : { ...PLAN, contact_email: null })),
  );
  renderInOrganization(<Usage />, ["manage_limits", "manage_billing"]);
  expect(await screen.findByText("Your plan could not be loaded")).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Starter plan" })).toBeInTheDocument();
  broken = false;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/To change your plan, contact us\./)).toBeInTheDocument();
});

it("does not show the plan's price to an admin", async () => {
  const calls = stubBackend(usageAnswers(() => PLAN));
  renderInOrganization(<Usage />, ["manage_limits"]);
  await screen.findByRole("heading", { name: "Starter plan" });
  expect(screen.queryByRole("heading", { name: "Your plan" })).not.toBeInTheDocument();
  expect(calls.map(({ path }) => path)).toEqual(["/usage"]);
});
