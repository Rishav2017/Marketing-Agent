import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import type { App, Faq } from "./data";
import { SubredditApp } from "./subreddit-app";

const ROOT = `/api/v1/organizations/${ORGANIZATION_ID}/subreddit-app`;
const fetchMock = vi.fn<typeof fetch>();

let app: App;
let faqs: Faq[];
/** Answers to changes, by "METHOD path". The two lists are answered from the values above. */
let answers: Record<string, () => Response>;

const FAQ: Faq = {
  id: "f1",
  question: "How do I export my invoices?",
  phrasings: ["Where can I download invoices?"],
  answer: "Open Billing and choose Export.",
  version: 3,
  approved_at: null,
};

beforeEach(() => {
  app = {
    enabled: false,
    subreddit: null,
    operator: "Acme",
    faqs: 0,
    approved_faqs: 0,
    exported_at: null,
    changed_since_export: false,
  };
  faqs = [];
  answers = {};
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (url, init) => {
    const path = String(url).split("?")[0]!.replace(ROOT, "");
    const method = init?.method ?? "GET";
    const change = answers[`${method} ${path}`];
    if (change) return change();
    if (method === "GET" && path === "") return Response.json(app);
    if (method === "GET" && path === "/faqs") {
      return Response.json({ items: faqs, total: faqs.length });
    }
    throw new Error(`Unexpected ${method} ${path}`);
  });
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const show = () => renderInOrganization(<SubredditApp />, ["manage_integrations"]);

function sent(method: string, path = "") {
  const call = fetchMock.mock.calls.find(
    ([url, init]) => String(url) === `${ROOT}${path}` && init?.method === method,
  );
  return call && JSON.parse(String(call[1]?.body ?? "null"));
}

it("is turned on only after confirming who moderates the subreddit", async () => {
  const user = userEvent.setup();
  show();
  expect(screen.getByRole("status")).toHaveTextContent("Loading the subreddit app");
  await user.type(await screen.findByLabelText("Subreddit"), "r/acmehelp");
  await user.click(screen.getByRole("button", { name: "Turn on" }));
  expect(screen.getByText("Confirm this to turn it on.")).toBeInTheDocument();
  expect(sent("PUT")).toBeUndefined();

  answers["PUT "] = () => {
    app = { ...app, enabled: true, subreddit: "acmehelp" };
    return Response.json(app);
  };
  await user.click(screen.getByRole("checkbox", { name: /moderates this subreddit/ }));
  await user.click(screen.getByRole("button", { name: "Turn on" }));
  expect(await screen.findByText(/does not stop an app that is already installed/)).toBeVisible();
  expect(sent("PUT")).toEqual({ enabled: true, subreddit: "r/acmehelp", we_moderate_it: true });
  expect(screen.getByRole("button", { name: "Turn off" })).toHaveFocus();
  expect(screen.getByRole("link", { name: "Integrations" })).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/integrations`,
  );
});

it("saves a new answer and shows which field was refused", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Add answer" }));
  const dialog = within(await screen.findByRole("dialog"));
  await user.type(dialog.getByLabelText("Question"), FAQ.question);
  await user.type(dialog.getByLabelText(/Other ways to ask it/), "One?\n\nTwo?");
  await user.type(dialog.getByLabelText("Answer"), "See acme.com");

  answers["POST /faqs"] = () =>
    Response.json(
      {
        error: {
          code: "invalid_input",
          message: "Invalid",
          fields: [{ field: "answer", message: "Leave out links." }],
        },
      },
      { status: 422 },
    );
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(await dialog.findByText("Leave out links.")).toBeInTheDocument();
  expect(sent("POST", "/faqs")).toEqual({
    question: FAQ.question,
    phrasings: ["One?", "Two?"],
    answer: "See acme.com",
  });

  answers["POST /faqs"] = () => {
    faqs = [FAQ];
    return Response.json(FAQ, { status: 201 });
  };
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("heading", { name: FAQ.question })).toBeInTheDocument();
  expect(screen.getByText("Not approved")).toBeInTheDocument();
});

it("approves the version on screen, and shows the new one if it changed", async () => {
  const user = userEvent.setup();
  faqs = [FAQ];
  show();
  answers["POST /faqs/f1/approve"] = () => {
    faqs = [{ ...FAQ, answer: "Newer words.", version: 4 }];
    return Response.json(
      { error: { code: "changed_meanwhile", message: "Someone changed this answer" } },
      { status: 409 },
    );
  };
  await user.click(await screen.findByRole("button", { name: /^Approve/ }));
  expect(sent("POST", "/faqs/f1/approve")).toEqual({ version: 3 });
  expect(await screen.findByText("Newer words.")).toBeInTheDocument();
  expect(screen.getAllByText("Someone changed this answer.").length).toBeGreaterThan(0);
});

it("keeps the keyboard's place after approving", async () => {
  const user = userEvent.setup();
  faqs = [FAQ];
  show();
  answers["POST /faqs/f1/approve"] = () => {
    faqs = [{ ...FAQ, approved_at: "2026-12-28T09:00:00Z" }];
    return Response.json(faqs[0]);
  };
  await user.click(await screen.findByRole("button", { name: /^Approve/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: /^Edit the answer/ })).toHaveFocus());
  expect(screen.getByText("Approved")).toBeInTheDocument();
  expect(screen.getAllByText("Answer approved").length).toBeGreaterThan(0);
});

it("removes an answer only after asking", async () => {
  const user = userEvent.setup();
  faqs = [FAQ];
  show();
  answers["DELETE /faqs/f1"] = () => {
    faqs = [];
    return new Response(null, { status: 204 });
  };
  await user.click(await screen.findByRole("button", { name: /^Remove the answer/ }));
  expect(sent("DELETE", "/faqs/f1")).toBeUndefined();
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(dialog.getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("No answers yet")).toBeInTheDocument();
});

it("gives the approved answers to copy, and says when they are out of date", async () => {
  const user = userEvent.setup();
  app = {
    ...app,
    enabled: true,
    subreddit: "acmehelp",
    faqs: 1,
    approved_faqs: 1,
    exported_at: "2026-12-28T10:00:00Z",
    changed_since_export: true,
  };
  faqs = [{ ...FAQ, approved_at: "2026-12-28T09:00:00Z" }];
  show();
  expect(await screen.findByText(/have changed since then/)).toBeInTheDocument();
  answers["POST /export"] = () => Response.json({ text: '{"format":"x"}', faqs: 1 });
  await user.click(screen.getByRole("button", { name: "Prepare answers" }));
  expect(await screen.findByLabelText("Text for the app")).toHaveValue('{"format":"x"}');
  await user.click(screen.getByRole("button", { name: "Copy text" }));
  expect(await screen.findByText("Copied.")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe('{"format":"x"}');
  await expectNoAccessibilityProblems();
});

it("cannot prepare answers before it is on and one is approved", async () => {
  show();
  expect(await screen.findByRole("button", { name: "Prepare answers" })).toBeDisabled();
  expect(screen.getByText("Turn on the subreddit app first.")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("offers to try again after an error", async () => {
  const user = userEvent.setup();
  answers["GET "] = () =>
    Response.json({ error: { code: "broken", message: "It broke" } }, { status: 400 });
  show();
  expect(await screen.findByText("It broke.")).toBeInTheDocument();
  delete answers["GET "];
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No answers yet")).toBeInTheDocument();
});

it("loads nothing for people who may not manage integrations", async () => {
  renderInOrganization(<SubredditApp />, ["view_work"]);
  expect(screen.getByText("Only owners and admins can use this page")).toBeInTheDocument();
  await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
});
