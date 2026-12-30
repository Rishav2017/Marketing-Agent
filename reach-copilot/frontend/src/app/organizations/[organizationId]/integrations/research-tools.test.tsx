import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { leaveFor } from "@/lib/leave-for";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { ResearchTools } from "./research-tools";
import { SignedIn } from "./signed-in/signed-in";

const navigation = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("@/lib/leave-for", () => ({ leaveFor: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(navigation.query),
}));
afterEach(() => vi.clearAllMocks());

const dialog = {
  id: "tool-1",
  name: "Dialog Reddit research",
  address: "https://mcp.dialog.tools/mcp",
  needs_sign_in: true,
  last_worked_at: null as string | null,
  problem: null as string | null,
};
const other = {
  ...dialog,
  id: "tool-2",
  name: "Other search",
  address: "https://search.example/mcp",
  needs_sign_in: false,
};

function show() {
  renderInOrganization(<ResearchTools />, ["manage_integrations"]);
}

function row(name: string) {
  return within(screen.getByRole("heading", { name }).closest("li")!);
}

it("connects the suggested tool and goes to its sign-in page", async () => {
  const user = userEvent.setup();
  let items: (typeof dialog)[] = [];
  const calls = stubBackend({
    "GET /research-tools": () => ({ items, provided: null }),
    "POST /research-tools": () => {
      items = [dialog];
      return dialog;
    },
    "POST /research-tools/tool-1/sign-in": () => ({
      url: "https://login.example/authorize?a=1",
    }),
  });
  show();
  await user.click(await screen.findByRole("button", { name: "Connect" }));
  await waitFor(() => expect(leaveFor).toHaveBeenCalledWith("https://login.example/authorize?a=1"));
  expect(calls.find(({ method }) => method === "POST")!.body).toEqual({
    name: dialog.name,
    address: dialog.address,
  });
  expect(await screen.findByText("Sign-in needed")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Connect" })).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it.each([
  [true, "Connected"],
  [false, "Not available"],
])("offers nothing to connect when the search is provided", async (provided, state) => {
  stubBackend({ "GET /research-tools": () => ({ items: [], provided }) });
  show();
  expect(await screen.findByText(state)).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByText(/Dialog/)).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it.each(["javascript:alert(1)", "http://login.example/"])("never goes to %s", async (url) => {
  const user = userEvent.setup();
  stubBackend({
    "GET /research-tools": () => ({ items: [dialog], provided: null }),
    "POST /research-tools/tool-1/sign-in": () => ({ url }),
  });
  show();
  await user.click(await screen.findByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(leaveFor).not.toHaveBeenCalled();
});

it("shows the state of each tool, tries one and asks another first", async () => {
  const user = userEvent.setup();
  const works = {
    ...dialog,
    needs_sign_in: false,
    last_worked_at: "2026-12-29T10:00:00Z",
  };
  const broken = { ...other, problem: "It answered with error 503." };
  let items = [works, broken];
  stubBackend({
    "GET /research-tools": () => ({ items, provided: null }),
    "POST /research-tools/tool-1/try": () => ({
      tool: works,
      found: 7,
      titles: ["Which CRM?"],
    }),
    "POST /research-tools/tool-2/try": () =>
      refusal(422, "tool_not_usable", "It took too long to answer."),
    "POST /research-tools/tool-2/first": () => ({
      provided: null,
      items: (items = [broken, works]),
    }),
  });
  show();
  expect(await screen.findByText("Working")).toBeInTheDocument();
  expect(row(other.name).getByText("Not working")).toBeInTheDocument();
  expect(row(other.name).getByText("It answered with error 503.")).toBeInTheDocument();

  await user.click(row(dialog.name).getByRole("button", { name: "Try it" }));
  expect(await screen.findByText(/found 7 threads/)).toBeInTheDocument();
  expect(screen.getByText("Which CRM?")).toBeInTheDocument();
  await user.click(row(other.name).getByRole("button", { name: "Try it" }));
  expect(await screen.findByText(/It took too long to answer/)).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  expect(row(dialog.name).queryByRole("button", { name: "Ask first" })).not.toBeInTheDocument();
  await user.click(row(other.name).getByRole("button", { name: "Ask first" }));
  await waitFor(() =>
    expect(screen.getAllByRole("heading", { level: 3 })[0]).toHaveTextContent(other.name),
  );
});

it("adds another tool with a key, and removes one", async () => {
  const user = userEvent.setup();
  let items = [dialog];
  const calls = stubBackend({
    "GET /research-tools": () => ({ items, provided: null }),
    "POST /research-tools": () => {
      items = [dialog, other];
      return other;
    },
    "DELETE /research-tools/tool-1": () => {
      items = [other];
      return new Response(null, { status: 204 });
    },
  });
  show();
  await user.click(await screen.findByRole("button", { name: "Add another tool" }));
  const form = within(await screen.findByRole("form", { name: "Research tool" }));
  await user.type(form.getByLabelText("Name"), other.name);
  await user.type(form.getByLabelText("MCP address"), "search.example");
  await user.click(form.getByRole("button", { name: "Check and add" }));
  expect(await form.findByText("The address must start with https://.")).toBeInTheDocument();
  await user.clear(form.getByLabelText("MCP address"));
  await user.type(form.getByLabelText("MCP address"), other.address);
  await user.type(form.getByLabelText(/Access key/), "key-1");
  expect(form.getByLabelText(/Access key/)).toHaveAttribute("type", "password");
  await expectNoAccessibilityProblems();
  await user.click(form.getByRole("button", { name: "Check and add" }));
  expect(await screen.findByRole("heading", { name: other.name })).toBeInTheDocument();
  expect(calls.find(({ method }) => method === "POST")!.body).toEqual({
    name: other.name,
    address: other.address,
    access_key: "key-1",
  });

  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Add a research tool" })).not.toBeInTheDocument(),
  );
  await user.click(row(dialog.name).getByRole("button", { name: "Remove" }));
  await user.click(
    within(await screen.findByRole("dialog", { name: /^Remove/ })).getByRole("button", {
      name: "Remove",
    }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument(),
  );
});

it("finishes a sign-in once and returns to the integrations", async () => {
  navigation.query = "code=one-time&state=abc";
  const calls = stubBackend({
    "POST /research-tools/sign-in": () => ({ ...dialog }),
  });
  renderInOrganization(<SignedIn />, ["manage_integrations"]);
  await waitFor(() =>
    expect(navigation.replace).toHaveBeenCalledWith(
      `/organizations/${ORGANIZATION_ID}/integrations`,
    ),
  );
  expect(calls.map(({ body }) => body)).toEqual([{ code: "one-time", state: "abc" }]);
});

it.each([
  ["error=access_denied&state=abc", /did not sign you in/],
  ["code=old&state=abc", /took too long/],
])("explains a sign-in that failed: %s", async (query, words) => {
  navigation.query = query;
  stubBackend({
    "POST /research-tools/sign-in": () =>
      refusal(409, "sign_in_failed", "The sign-in did not work or took too long. Try again."),
  });
  renderInOrganization(<SignedIn />, ["manage_integrations"]);
  expect(await screen.findByText(words)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Back to integrations" })).toBeInTheDocument();
  expect(navigation.replace).not.toHaveBeenCalled();
  await expectNoAccessibilityProblems();
});
