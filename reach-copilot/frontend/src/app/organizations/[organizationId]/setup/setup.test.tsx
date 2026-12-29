import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { Setup } from "./setup";
import { WhatNext } from "./what-next";

const RESEARCHER: Permission[] = ["view_work", "manage_discovery", "propose_policies"];
const ADMIN: Permission[] = ["view_work", "manage_settings", "manage_team", "approve_policies"];

const NO_FACTS = {
  company_name: null,
  product_name: null,
  category: null,
  value_proposition: null,
  description: null,
  core_features: [],
  target_audience: [],
  customer_problems: [],
  use_cases: [],
  differentiators: [],
  public_pricing: [],
};

function found(text: string, quote = text) {
  return { text, origin: "website", quote, page_url: "https://acme.com/about" };
}
function idea(text: string) {
  return { text, origin: "ai_suggestion", quote: null, page_url: null };
}

function suggestion(changes: object = {}) {
  return {
    id: "s1",
    status: "ready",
    website_url: "acme.com",
    created_at: "2026-12-28T10:00:00Z",
    error: null,
    result: {
      profile: {
        product: {
          ...NO_FACTS,
          company_name: found("Acme", "<a href='https://evil.example'>Acme</a> makes desks"),
          core_features: [found("Shared inbox"), idea("Reports")],
        },
        competitors: [idea("Rival")],
        keywords: [found("help desk"), idea("inbox")],
        search_queries: [],
        subreddits: [idea("saas")],
      },
      pages_read: ["https://acme.com/about"],
      incomplete: false,
    },
    ...changes,
  };
}

/** A small stand-in for the backend. Tests change what it holds. */
const server = {
  product: { version: 0, updated_at: null as string | null, facts: NO_FACTS as object },
  website: null as string | null,
  keywords: [] as string[],
  suggestion: null as object | null,
  /** Answers instead of the usual one, by "METHOD /path". */
  answers: {} as Record<string, () => Response>,
  sent: [] as { request: string; body: unknown }[],
};

function refuse(status: number, code: string, message: string, fields?: object[]) {
  return () => Response.json({ error: { code, message, fields } }, { status });
}

const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
  const path = String(input)
    .replace(`/api/v1/organizations/${ORGANIZATION_ID}`, "")
    .replace(/\?.*/, "");
  const request = `${init?.method} ${path}`;
  if (init?.method !== "GET") {
    server.sent.push({ request, body: init?.body ? JSON.parse(String(init.body)) : null });
  }
  if (server.answers[request]) return server.answers[request]();
  switch (request) {
    case "GET ":
      return Response.json({ website_url: server.website });
    case "GET /product":
      return Response.json(server.product);
    case "GET /keywords":
      return Response.json({
        items: server.keywords.map((text) => ({ text })),
        total: server.keywords.length,
      });
    case "GET /competitors":
    case "GET /search-queries":
    case "GET /subreddits":
      return Response.json({ items: [], total: 0 });
    case "GET /profile-suggestion":
      return Response.json(server.suggestion);
    case "POST /profile-suggestion":
      server.suggestion = suggestion({ status: "running", result: null });
      return Response.json(server.suggestion, { status: 202 });
    case "DELETE /profile-suggestion":
      server.suggestion = null;
      return new Response(null, { status: 204 });
    case "POST /profile-confirmation":
      server.suggestion = null;
      return Response.json({ ...server.product, version: server.product.version + 1 });
    default:
      throw new Error(`Unexpected request: ${request}`);
  }
});

beforeEach(() => {
  Object.assign(server, {
    product: { version: 0, updated_at: null, facts: NO_FACTS },
    website: null,
    keywords: [],
    suggestion: null,
    answers: {},
    sent: [],
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("confirm", vi.fn(() => true));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const confirmations = () => server.sent.filter(({ request }) => request.endsWith("confirmation"));

it("reads the website, shows its progress and then the suggestions", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  renderInOrganization(<Setup />, RESEARCHER);

  await user.click(await screen.findByRole("button", { name: "Read my website" }));
  expect(screen.getByText("Enter your website address.")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Website address"), "acme.com");
  await user.click(button("Read my website"));

  expect(await screen.findByRole("heading", { name: "Reading your website" })).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("We are reading acme.com");
  expect(server.sent[0].body).toEqual({ website_url: "acme.com" });

  server.suggestion = suggestion();
  await vi.advanceTimersByTimeAsync(2100);
  expect(await screen.findByRole("heading", { name: "Check what we found" })).toHaveFocus();
  expect(confirmations()).toEqual([]);
});

it("shows why the website could not be read, and still allows typing by hand", async () => {
  server.suggestion = suggestion({
    status: "failed",
    result: null,
    error: { code: "dns_failed", message: "This website name could not be found." },
  });
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);

  expect(await screen.findByRole("alert")).toHaveTextContent("This website name could not be found.");
  expect(screen.getByLabelText("Website address")).toHaveValue("acme.com");
  expect(button("Try again")).toBeEnabled();
  await expectNoAccessibilityProblems();

  await user.click(button("Enter it by hand"));
  expect(screen.getByRole("heading", { name: "Your profile" })).toBeInTheDocument();
});

it.each([
  [refuse(422, "private_address", "This address is not on the public internet."), /not on the public/],
  [refuse(429, "rate_limited", "Too many"), /Too many attempts/],
  [refuse(503, "redis_unavailable", "Redis unavailable"), /not available at the moment/],
])("explains a start that was refused", async (answer, message) => {
  server.answers["POST /profile-suggestion"] = answer;
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);

  await user.type(await screen.findByLabelText("Website address"), "acme.com");
  await user.click(button("Read my website"));
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(button("Enter it by hand")).toBeEnabled();
});

it("marks where each text came from and shows quotes as plain text", async () => {
  server.suggestion = suggestion();
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);

  const features = await screen.findByRole("group", { name: "Core features" });
  expect(within(features).getByText("Found on your website")).toBeInTheDocument();
  expect(within(features).getByText("AI suggestion")).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  const quote = screen.getByText("<a href='https://evil.example'>Acme</a> makes desks");
  expect(quote).not.toBeVisible();
  await user.click(button("Show quote for company name"));
  expect(quote).toBeVisible();
  expect(screen.queryAllByRole("link")).toEqual([]);

  await user.type(within(features).getByLabelText("core feature 2"), " and charts");
  expect(within(features).getByText("Your own")).toBeInTheDocument();
});

it("saves edited, added and removed items without their quotes, then says what is next", async () => {
  server.suggestion = suggestion();
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);

  const keywords = await screen.findByRole("group", { name: "Keywords" });
  await user.click(within(keywords).getByRole("button", { name: "Remove keyword 1" }));
  expect(within(keywords).getByRole("button", { name: "Add keyword" })).toHaveFocus();
  await user.type(within(keywords).getByLabelText("keyword 1"), " app{Enter}crm");
  expect(confirmations()).toEqual([]);
  await user.click(button("Confirm and save"));

  expect(await screen.findByRole("heading", { name: /What next/ })).toHaveFocus();
  expect(confirmations()[0].body).toEqual({
    version: 0,
    website_url: "acme.com",
    product: {
      ...NO_FACTS,
      company_name: { text: "Acme", origin: "website" },
      core_features: [
        { text: "Shared inbox", origin: "website" },
        { text: "Reports", origin: "ai_suggestion" },
      ],
    },
    competitors: [{ text: "Rival", origin: "ai_suggestion" }],
    keywords: [
      { text: "inbox app", origin: "user" },
      { text: "crm", origin: "user" },
    ],
    search_queries: [],
    subreddits: [{ text: "saas", origin: "ai_suggestion" }],
  });
  // A Researcher cannot invite people, so that step only says who can.
  expect(screen.getByRole("link", { name: "Check the subreddit rules" })).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/policies`,
  );
  expect(screen.queryByRole("link", { name: "Invite your team" })).toBeNull();
  await expectNoAccessibilityProblems();
});

it("puts the backend's objections next to the right items and keeps the edits", async () => {
  server.answers["POST /profile-confirmation"] = refuse(422, "validation_error", "Not valid.", [
    { field: "subreddits.0.text", message: "This is not a subreddit." },
    { field: "website_url", message: "This is not a valid public website address." },
  ]);
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);
  await user.click(await screen.findByRole("button", { name: "Enter it by hand" }));

  await user.click(button("Confirm and save"));
  expect(screen.getByLabelText("Company name")).toHaveFocus();
  expect(confirmations()).toEqual([]);

  await user.type(screen.getByLabelText("Company name"), "Acme");
  await user.type(screen.getByLabelText(/^Website/), "nope");
  await user.click(button("Add subreddit"));
  await user.keyboard("{Enter}not one!");
  await user.click(button("Confirm and save"));

  expect(await screen.findByText("This is not a subreddit.")).toBeInTheDocument();
  // The first one was left empty and never sent.
  expect(screen.getByLabelText("subreddit 1")).toBeValid();
  expect(screen.getByLabelText("subreddit 2")).toBeInvalid();
  expect(screen.getByLabelText(/^Website/)).toHaveFocus();
  expect(screen.getByLabelText("Company name")).toHaveValue("Acme");
});

it("does not overwrite a newer version", async () => {
  server.suggestion = suggestion();
  server.answers["POST /profile-confirmation"] = refuse(409, "profile_changed", "Someone else changed it.");
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);

  await user.click(await screen.findByRole("button", { name: "Confirm and save" }));
  await screen.findByText("Someone else changed it.");
  // The other person confirmed the suggestion, so it is gone.
  server.suggestion = null;
  server.product = { version: 1, updated_at: "2026-12-28T10:00:00Z", facts: NO_FACTS };
  await user.click(button("Load the latest version"));

  expect(await screen.findByRole("heading", { name: "Your profile is saved" })).toBeInTheDocument();
});

it("keeps saved facts and offers what the website says now", async () => {
  server.product = {
    version: 4,
    updated_at: "2026-12-28T10:00:00Z",
    facts: {
      ...NO_FACTS,
      company_name: { text: "Acme Inc", origin: "user" },
      core_features: [{ text: "shared  inbox", origin: "user" }],
    },
  };
  server.keywords = ["Help desk"];
  server.suggestion = suggestion();
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);

  const name = await screen.findByLabelText("Company name");
  expect(name).toHaveValue("Acme Inc");
  const features = screen.getByRole("group", { name: "Core features" });
  expect(within(features).getAllByRole("textbox")).toHaveLength(2);
  expect(within(features).getAllByText("New")).toHaveLength(1);
  const keywords = screen.getByRole("group", { name: "Keywords" });
  expect(within(keywords).getByText(/1 already saved/)).toBeInTheDocument();
  expect(within(keywords).getAllByRole("textbox")).toHaveLength(1);

  await user.click(button("Use this for company name"));
  expect(name).toHaveValue("Acme");
  await user.click(button("Confirm and save"));
  await waitFor(() => expect(confirmations()).toHaveLength(1));
  expect(confirmations()[0].body).toMatchObject({
    version: 4,
    product: { company_name: { text: "Acme", origin: "website" } },
  });
});

it("lets an Admin save the facts and leaves the lists to others", async () => {
  server.suggestion = suggestion();
  const user = userEvent.setup();
  renderInOrganization(<Setup />, ADMIN);

  expect(await screen.findByText(/Only an Owner or Researcher can add/)).toBeInTheDocument();
  expect(screen.getByText("Rival")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add keyword" })).toBeNull();
  await user.click(button("Confirm and save"));

  await screen.findByRole("heading", { name: /What next/ });
  expect(confirmations()[0].body).toMatchObject({
    product: { company_name: { text: "Acme", origin: "website" } },
    competitors: [],
    keywords: [],
    search_queries: [],
    subreddits: [],
  });
});

it("links what is next to the pages where it is done", () => {
  renderInOrganization(<WhatNext onBack={() => {}} />, ["publish_replies", "manage_team", "approve_policies"]);
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(
    ["/settings/identities", "/team", "/policies"].map((path) => `/organizations/${ORGANIZATION_ID}${path}`),
  );
});

it("tells other roles who can do this", () => {
  renderInOrganization(<Setup />, ["view_work", "publish_replies"]);
  expect(screen.getByText(/Ask an Owner, Admin or Researcher/)).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/product"), expect.anything());
});

it("warns before unsaved edits are lost", async () => {
  const user = userEvent.setup();
  renderInOrganization(
    <>
      <a href="/elsewhere">Elsewhere</a>
      <Setup />
    </>,
    RESEARCHER,
  );
  await user.click(await screen.findByRole("button", { name: "Enter it by hand" }));
  const closing = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(closing()).toBe(false);

  await user.type(screen.getByLabelText("Company name"), "Acme");
  expect(closing()).toBe(true);
  vi.mocked(window.confirm).mockReturnValue(false);
  await user.click(screen.getByRole("link", { name: "Elsewhere" }));
  await user.click(button("Back"));
  expect(window.confirm).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("Company name")).toHaveValue("Acme");
});

it("can try again when the setup does not load", async () => {
  server.answers["GET /product"] = refuse(403, "not_allowed", "Your role does not allow this");
  const user = userEvent.setup();
  renderInOrganization(<Setup />, RESEARCHER);
  expect(await screen.findByRole("alert")).toHaveTextContent("Your role does not allow this.");
  server.answers = {};
  await user.click(button("Try again"));
  expect(await screen.findByLabelText("Website address")).toBeInTheDocument();
});
