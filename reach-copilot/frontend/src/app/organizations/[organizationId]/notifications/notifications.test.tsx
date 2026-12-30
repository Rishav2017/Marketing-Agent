import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { describeNotification } from "./kinds";
import { Notifications } from "./notifications";

const limit = notification("n1", "usage_limit", { limit: "AI searches", percent_used: 80 });
const pending = notification("n2", "approval_pending", { draft_id: "d", community: "saas" });
const unknown = notification("n3", "something_new", {}, "2026-12-27T10:00:00Z");

function notification(id: string, kind: string, payload: object, read_at: string | null = null) {
  return { id, kind, payload, created_at: "2026-12-27T09:00:00Z", read_at };
}

function open({ olderPage }: { olderPage?: () => unknown } = {}) {
  let unread = [limit, pending];
  let delivery = "in_app";
  const calls = stubBackend({
    "GET /notifications": ({ query }) => {
      if (query.cursor) return olderPage?.() ?? { items: [unknown], next_cursor: null };
      if (query.unread === "true") return { items: unread, next_cursor: null };
      return { items: [limit, pending], next_cursor: "n2" };
    },
    "GET /notifications/unread-count": () => ({ unread: unread.length }),
    "POST /notifications/n2/read": () => {
      unread = [limit];
      return new Response(null, { status: 204 });
    },
    "POST /notifications/read-all": () => {
      unread = [];
      return new Response(null, { status: 204 });
    },
    "GET /notifications/preferences": () => ({ items: [{ kind: "usage_limit", delivery }] }),
    "PUT /notifications/preferences/usage_limit": ({ body }) => {
      ({ delivery } = body as { delivery: string });
      return { kind: "usage_limit", delivery };
    },
  });
  renderInOrganization(<Notifications />, ["view_organization"]);
  return calls;
}

it("lists notifications page by page, with a link where one helps", async () => {
  const user = userEvent.setup();
  const calls = open();
  expect(
    await screen.findByRole("link", { name: "A reply in r/saas is waiting for approval." }),
  ).toHaveAttribute("href", `/organizations/${ORGANIZATION_ID}/replies`);
  expect(screen.getByRole("link", { name: /used 80% of a limit: AI searches/ })).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await user.click(screen.getByRole("button", { name: "Show older ones" }));
  expect(await screen.findByText("something new")).toBeInTheDocument();
  expect(calls.at(-1)?.query).toEqual({ unread: "false", cursor: "n2" });
  expect(screen.queryByRole("button", { name: "Show older ones" })).not.toBeInTheDocument();
});

it("marks one as read, and all of them", async () => {
  const user = userEvent.setup();
  open();
  await user.click(await screen.findByRole("tab", { name: "Unread (2)" }));
  await user.click(await screen.findByRole("button", { name: /^Mark as read: A reply/ }));
  expect(await screen.findByRole("tab", { name: "Unread (1)" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(/waiting for approval/)).not.toBeInTheDocument());

  await user.click(screen.getByRole("button", { name: "Mark all as read" }));
  expect(await screen.findByText("Nothing unread")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Mark all as read" })).not.toBeInTheDocument();
});

it("starts again when the place in the list is gone", async () => {
  const user = userEvent.setup();
  open({ olderPage: () => refusal(422, "invalid_cursor", "Start again from the first page") });
  await user.click(await screen.findByRole("button", { name: "Show older ones" }));
  await user.click(await screen.findByRole("button", { name: "Load the list again" }));
  expect(await screen.findByRole("button", { name: "Show older ones" })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("saves how the person wants to hear about a kind", async () => {
  const user = userEvent.setup();
  const calls = open();
  await user.click(screen.getByRole("tab", { name: "Preferences" }));
  const select = await screen.findByRole("combobox", { name: "Usage limits" });
  expect(select).toHaveTextContent("In the app");
  await expectNoAccessibilityProblems();
  await user.click(select);
  await user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Off" }));
  await waitFor(() => expect(select).toHaveTextContent("Off"));
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ delivery: "off" });
});

it("leads to the thread a notification is about, if it names one", () => {
  const thread_id = "22222222-2222-4222-8222-222222222222";
  const pathOf = (payload: object) => describeNotification("drafts_ready", payload).path;
  expect(pathOf({ thread_id })).toBe(`/replies/${thread_id}`);
  expect(pathOf({})).toBe("/replies");
  expect(pathOf({ thread_id: "../settings" })).toBe("/replies");
});

it("leads to the thread that was assigned", () => {
  const thread_id = "22222222-2222-4222-8222-222222222222";
  expect(describeNotification("thread_assigned", { thread_id, community: "saas" })).toEqual({
    text: "A thread in r/saas was assigned to you.",
    path: `/opportunities/${thread_id}`,
  });
});

it("names an engine that did not answer", () => {
  expect(describeNotification("visibility_engine_failed", { engine: "chatgpt" })).toEqual({
    text: "ChatGPT did not answer any question in an AI visibility check.",
    path: "/visibility",
  });
});

it("says which outside service is down", () => {
  const textOf = (payload: object) => describeNotification("integration_failed", payload).text;
  expect(textOf({ service: "google_search" })).toBe(
    "Google search is not answering, so some work was not done.",
  );
  expect(textOf({ service: "new" })).toMatch(/^An outside service is not answering/);
});
