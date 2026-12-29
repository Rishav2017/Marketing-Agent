import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { describeNotification } from "../notifications/kinds";
import { dayOf, momentOf } from "./[publishedReplyId]/check-dialog";
import { PublishedReply } from "./[publishedReplyId]/published-reply";
import { PublishedReplies } from "./published-replies";

const { listeners } = vi.hoisted(() => ({ listeners: new Set<() => void>() }));

/** Follows the address bar, as Next.js does. */
vi.mock("next/navigation", async (original) => {
  const { useMemo, useSyncExternalStore } = await import("react");
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }
  return {
    ...(await original<typeof import("next/navigation")>()),
    useSearchParams: () => {
      const search = useSyncExternalStore(subscribe, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
for (const name of ["pushState", "replaceState"] as const) {
  const change = window.history[name].bind(window.history);
  window.history[name] = (...values) => {
    change(...values);
    listeners.forEach((listener) => listener());
  };
}

const PUBLISHER: Permission[] = ["view_work", "publish_replies"];
const ID = "22222222-2222-4222-8222-222222222222";

const item = {
  id: ID,
  thread_id: "33333333-3333-4333-8333-333333333333",
  thread_title: "Which help desk?",
  community: "saas",
  url: "https://www.reddit.com/comments/abc/_/kx1/",
  poster_name: "Mira",
  published_at: "2026-12-10T10:00:00Z",
  status: "live",
  status_checked_at: "2026-12-18T10:00:00Z",
  upvotes: 12,
  upvotes_checked_at: "2026-12-15T10:00:00Z",
  google_position: 3,
  google_position_checked_at: "2026-12-21T10:00:00Z",
};
const check = {
  id: "c2",
  status: "live",
  upvotes: null,
  checked_at: "2026-12-18T10:00:00Z",
  checked_by_email: "mira@example.com",
};
const details = {
  ...item,
  text: "Write down your needs.\n\nI work at <b>Acme</b>.",
  mentions_product: true,
  reddit_username: "mira_acme",
  checks: [
    check,
    {
      ...check,
      id: "c1",
      upvotes: 12,
      checked_at: "2026-12-15T10:00:00Z",
      checked_by_email: null,
    },
  ],
  positions: [
    {
      feed: "ranking",
      query: "best help desk",
      first_seen_at: "2026-12-07T10:00:00Z",
      last_checked_at: "2026-12-21T10:00:00Z",
      position_history: [
        { checked_at: "2026-12-14T10:00:00Z", position: 5 },
        { checked_at: "2026-12-21T10:00:00Z", position: 3 },
      ],
    },
  ],
};
const nothingKnown = {
  ...details,
  status: "unknown",
  status_checked_at: null,
  upvotes: null,
  upvotes_checked_at: null,
  google_position: null,
  google_position_checked_at: null,
  checks: [],
  positions: [],
};
const filters = {
  communities: ["saas"],
  publishers: [{ poster_id: "44444444-4444-4444-8444-444444444444", name: "Mira" }],
};

beforeEach(() => window.history.replaceState(null, "", "/"));
afterEach(() => vi.unstubAllGlobals());

function choose(name: string, option: string) {
  const user = userEvent.setup();
  return user
    .click(screen.getByRole("combobox", { name }))
    .then(async () =>
      user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: option })),
    );
}

// The list

it("shows each number with the day it is from, and what nobody has checked", async () => {
  const unknown = { ...nothingKnown, id: "p2", thread_title: null };
  stubBackend({
    "GET /published-replies": () => ({ items: [item, unknown], total: 2 }),
    "GET /published-replies/filters": () => filters,
  });
  renderInOrganization(<PublishedReplies />, PUBLISHER);
  const known = (await screen.findByRole("link", { name: "Which help desk?" })).closest("tr")!;
  expect(within(known).getByRole("link")).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/published/${ID}`,
  );
  for (const words of ["Live", "Checked Dec 18, 2026", "12", "Checked Dec 15, 2026", "3"])
    expect(known).toHaveTextContent(words);
  const other = screen.getByRole("link", { name: "Untitled thread in r/saas" }).closest("tr")!;
  expect(other).toHaveTextContent("UnknownNot checked yetNot enteredNot checked");
  await expectNoAccessibilityProblems();
});

it("filters through the address and sends only what is chosen", async () => {
  const calls = stubBackend({
    "GET /published-replies": () => ({ items: [item], total: 1 }),
    "GET /published-replies/filters": () => filters,
  });
  const asked = () =>
    calls.filter(({ path }) => path === "/published-replies").map(({ query }) => query);
  window.history.replaceState(null, "", "/?from=2026-12-01&to=nonsense&publisher=1&page=x");
  renderInOrganization(<PublishedReplies />, PUBLISHER);
  await screen.findByRole("link", { name: "Which help desk?" });
  await choose("Status", "Removed");
  expect(new URLSearchParams(window.location.search).get("status")).toBe("removed");
  await choose("Sort by", "Most upvotes");
  expect(new URLSearchParams(window.location.search).get("sort")).toBe("upvotes");
  await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "desk");
  await waitFor(() => expect(asked()).toHaveLength(4));
  const always = { page: "1", page_size: "25", published_from: "2026-12-01" };
  expect(asked()).toEqual([
    { ...always, sort: "published" },
    { ...always, sort: "published", status: "removed" },
    { ...always, sort: "upvotes", status: "removed" },
    { ...always, sort: "upvotes", status: "removed", search: "desk" },
  ]);
  await userEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
  await waitFor(() => expect(asked().at(-1)).toEqual({ page: "1", page_size: "25", sort: "upvotes" }));
});

it("says what to do while there is nothing, and offers another try after a failure", async () => {
  let answer: () => unknown = () => refusal(500, "internal_error", "Something went wrong.");
  stubBackend({
    "GET /published-replies": () => answer(),
    "GET /published-replies/filters": () => ({ communities: [], publishers: [] }),
  });
  renderInOrganization(<PublishedReplies />, PUBLISHER);
  const retry = await screen.findByRole("button", { name: "Try again" }, { timeout: 10_000 });
  answer = () => ({ items: [], total: 0 });
  await userEvent.click(retry);
  expect(await screen.findByText("No published replies yet")).toBeVisible();
}, 15_000);

it("is closed to roles that may not see replies", () => {
  stubBackend({});
  const list = renderInOrganization(<PublishedReplies />, ["view_analytics"]);
  expect(screen.getByText("Your role cannot see replies")).toBeVisible();
  list.unmount();
  renderInOrganization(<PublishedReply id={ID} />, ["view_analytics"]);
  expect(screen.getByRole("heading", { level: 1, name: "Published reply" })).toBeVisible();
});

// One reply

it("says where every number comes from, with its history", async () => {
  stubBackend({ [`GET /published-replies/${ID}`]: () => details });
  renderInOrganization(<PublishedReply id={ID} />, ["view_work"]);
  await screen.findByRole("heading", { level: 1, name: "Which help desk?" });
  expect(screen.getByText("Entered by hand, seen on Dec 18, 2026")).toBeVisible();
  expect(screen.getByText("Entered by hand, seen on Dec 15, 2026")).toBeVisible();
  expect(screen.getByText("Measured on Dec 21, 2026")).toBeVisible();
  expect(screen.getByText(/I work at <b>Acme<\/b>/)).toBeVisible();
  expect(screen.getByRole("table", { name: "Positions for best help desk" })).toHaveTextContent("Up 2");
  const history = screen.getByRole("table", { name: "Check history" });
  expect(history).toHaveTextContent("mira@example.com");
  expect(history).toHaveTextContent("Someone who left");
  expect(screen.getByRole("link", { name: /Open the reply/ })).toHaveAttribute("href", item.url);
  expect(screen.queryByRole("button", { name: "Update status" })).toBeNull();
  await expectNoAccessibilityProblems();
});

it("shows nothing as zero while nobody has looked", async () => {
  stubBackend({ [`GET /published-replies/${ID}`]: () => nothingKnown });
  renderInOrganization(<PublishedReply id={ID} />, PUBLISHER);
  expect(await screen.findByText("Nobody has looked yet")).toBeVisible();
  expect(screen.getByText("Not entered")).toBeVisible();
  expect(screen.getByText("Not checked")).toBeVisible();
  expect(screen.getByText(/None of your Google searches has found this thread/)).toBeVisible();
});

it("records what the publisher saw and shows a refusal next to its field", async () => {
  const user = userEvent.setup();
  let refuse = true;
  const calls = stubBackend({
    [`GET /published-replies/${ID}`]: () => details,
    [`POST /published-replies/${ID}/checks`]: () =>
      refuse
        ? refusal(422, "invalid_upvotes", "Enter the number of upvotes shown on the reply.")
        : Response.json(check, { status: 201 }),
  });
  renderInOrganization(<PublishedReply id={ID} />, PUBLISHER);
  await user.click(await screen.findByRole("button", { name: "Update status" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Choose what you saw.")).toBeVisible();
  await choose("Status", "Removed by a moderator or a filter");
  await user.type(screen.getByLabelText(/Upvotes/), "-4");
  await expectNoAccessibilityProblems();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Enter the number of upvotes shown on the reply.")).toBeVisible();
  refuse = false;
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save" })).not.toHaveAttribute("aria-busy"),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Update status" })).toBeNull());
  expect(calls.findLast(({ method }) => method === "POST")?.body).toEqual({
    status: "removed",
    upvotes: -4,
    checked_at: null,
  });
  await waitFor(() => expect(calls.filter(({ method }) => method === "GET")).toHaveLength(2));
});

it("turns the chosen day into a moment the backend accepts", () => {
  const now = new Date(2026, 11, 20, 9);
  const published = new Date(2026, 11, 10, 18);
  const at = (day: string) => momentOf(day, published.toISOString(), now);
  expect(at(dayOf(now))).toBeNull();
  expect(at("2026-12-15")).toBe(new Date(2026, 11, 15, 12).toISOString());
  expect(at("2026-12-10")).toBe(published.toISOString());
});

it("does not find a reply that is not there", async () => {
  stubBackend({
    [`GET /published-replies/${ID}`]: () => refusal(404, "not_found", "Not found."),
  });
  renderInOrganization(<PublishedReply id={ID} />, PUBLISHER);
  expect(
    await screen.findByRole("heading", { level: 1, name: "This published reply was not found" }),
  ).toBeVisible();
});

it("is where the notifications about a reply lead", () => {
  for (const kind of ["status_reminder", "reply_removed"]) {
    expect(describeNotification(kind, { published_reply_id: ID }).path).toBe(`/published/${ID}`);
    expect(describeNotification(kind, { published_reply_id: "../team" }).path).toBe("/published");
  }
});
