import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { FreshThreads } from "../fresh/fresh-threads";
import { RankingThreads } from "../ranking/ranking-threads";
import { Opportunity } from "./[threadId]/opportunity";
import { Opportunities } from "./opportunities";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  ...(await import("@/test/address-bar")),
  useRouter: () => ({ push }),
}));

const OWNER: Permission[] = ["view_work", "manage_discovery", "edit_drafts"];
const REVIEWER: Permission[] = ["view_work", "edit_drafts"];
const PUBLISHER: Permission[] = ["view_work", "publish_replies"];
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const score = {
  total: 72,
  is_opportunity: true,
  intent_type: "looking_to_buy",
  intent_level: "high",
  reason: "They ask which <i>inbox</i> to buy.",
  breakdown: [
    { dimension: "buyer_intent", known: true, rating: 90, weight: 30, contribution: 52 },
    { dimension: "search_visibility", known: false, rating: null, weight: 10, contribution: 0 },
  ],
  based_on: "snippet",
  model: "small-model",
  assessed_at: "2026-12-20T10:00:00Z",
};
const thread = {
  id: "t1",
  url: "https://www.reddit.com/comments/abc1/",
  community: "saas",
  title: "Best <b>inbox</b>?",
  snippet: "See <a href='https://evil.example'>this</a>",
  posted_at: ago(5),
  status: "new",
  assignee: null as { user_id: string; name: string } | null,
  feeds: ["ranking", "fresh"],
  google_position: 2 as number | null,
  google_position_checked_at: "2026-12-28T10:00:00Z" as string | null,
  previous_google_position: 5 as number | null,
  entered_top_ten_at: null as string | null,
  entered_top_ten_query: null as string | null,
  first_seen_at: "2026-12-01T10:00:00Z",
  last_seen_at: "2026-12-28T10:00:00Z",
  score: score as typeof score | null,
};
const details = {
  ...thread,
  found_by: [
    {
      feed: "ranking",
      query: "best inbox reddit",
      first_seen_at: "2026-12-14T10:00:00Z",
      last_checked_at: "2026-12-28T10:00:00Z",
      position_history: [
        { checked_at: "2026-12-14T10:00:00Z", position: 5 },
        { checked_at: "2026-12-21T10:00:00Z", position: null },
        { checked_at: "2026-12-28T10:00:00Z", position: 2 },
      ],
    },
    {
      feed: "fresh",
      query: "inbox help",
      first_seen_at: "2026-12-28T10:00:00Z",
      last_checked_at: "2026-12-28T10:00:00Z",
      position_history: [],
    },
  ],
};
const noText = () => refusal(404, "no_thread_text", "No text was added to this thread.");
const text = {
  post: "Hello <script>alert(1)</script>",
  comments: null,
  added_at: "2026-12-20T10:00:00Z",
  delete_at: "2027-03-20T10:00:00Z",
};

function listOf(...items: object[]) {
  return { items, total: items.length };
}

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}

beforeEach(() => {
  push.mockReset();
  act(() => window.history.replaceState(null, "", "/"));
});

it("lists what is worth answering, as plain text", async () => {
  const calls = stubBackend({ "GET /threads": () => listOf(thread) });
  renderInOrganization(<Opportunities />, OWNER);

  const link = await screen.findByRole("link", { name: "Best <b>inbox</b>?" });
  expect(link).toHaveAttribute("href", `/organizations/${ORGANIZATION_ID}/opportunities/t1`);
  expect(screen.getByText("See <a href='https://evil.example'>this</a>")).toBeInTheDocument();
  expect(screen.getByText("r/saas · Posted 5 hours ago")).toBeInTheDocument();
  expect(screen.getByText("Score 72 of 100")).toBeInTheDocument();
  expect(calls[0].query).toMatchObject({ is_opportunity: "true", sort: "score", page: "1" });
  await expectNoAccessibilityProblems();
});

it("keeps filters, order, search and page in the address", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({ "GET /threads": () => ({ items: [thread], total: 60 }) });
  renderInOrganization(<Opportunities />, OWNER);
  await screen.findByText("60 threads");

  await user.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(calls.at(-1)?.query.page).toBe("2"));
  expect(window.location.search).toBe("?page=2");

  await choose(user, "Sort by", "Newest post");
  await user.click(screen.getByRole("button", { name: "Filters" }));
  await choose(user, "Intent level", "High intent");
  await choose(user, "Assigned to", "Me");
  await user.type(screen.getByRole("searchbox", { name: "Search" }), " inbox ");
  await waitFor(() =>
    expect(calls.at(-1)?.query).toMatchObject({
      sort: "posted",
      intent_level: "high",
      assigned_to: "1",
      search: "inbox",
      page: "1",
    }),
  );
  expect(window.location.search).toBe("?sort=posted&intent=high&assigned=me&q=inbox");
  expect(screen.getByRole("button", { name: "Filters (2)" })).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await user.click(screen.getByRole("button", { name: "Clear search and filters" }));
  await waitFor(() => expect(window.location.search).toBe("?sort=posted"));
  expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("");
});

it("opens with what the address asks for and ignores nonsense in it", async () => {
  act(() => window.history.replaceState(null, "", "/?status=dismissed&intent=huge&page=-4&q=crm"));
  const calls = stubBackend({ "GET /threads": () => listOf() });
  renderInOrganization(<Opportunities />, OWNER);

  expect(await screen.findByText("No thread matches")).toBeInTheDocument();
  expect(calls[0].query).toMatchObject({ status: "dismissed", search: "crm", page: "1" });
  expect(calls[0].query).not.toHaveProperty("intent_level");
});

it("goes back to the last page when the asked one is gone", async () => {
  act(() => window.history.replaceState(null, "", "/?page=9"));
  const calls = stubBackend({
    "GET /threads": ({ query }) => ({ items: query.page === "2" ? [thread] : [], total: 30 }),
  });
  renderInOrganization(<Opportunities />, OWNER);
  expect(await screen.findByText("Best <b>inbox</b>?")).toBeInTheDocument();
  expect(calls.at(-1)?.query.page).toBe("2");
});

it("explains an empty list and a failed one", async () => {
  const user = userEvent.setup();
  let works = false;
  stubBackend({
    "GET /threads": () => (works ? listOf() : refusal(400, "broken", "It broke")),
  });
  renderInOrganization(<Opportunities />, OWNER);
  expect(await screen.findByRole("alert")).toHaveTextContent("It broke.");
  works = true;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Nothing to answer yet")).toBeInTheDocument();
});

it("dismisses, and asks first only when text would be lost", async () => {
  const user = userEvent.setup();
  let hasText = false;
  let status = "new";
  const calls = stubBackend({
    "GET /threads": () => (status === "new" ? listOf(thread) : listOf()),
    "GET /threads/t1/text": () => (hasText ? text : noText()),
    "PATCH /threads/t1": ({ body }) => {
      status = (body as { status: string }).status;
      return { ...thread, status };
    },
  });
  const first = renderInOrganization(<Opportunities />, REVIEWER);
  await user.click(await screen.findByRole("button", { name: /^Actions for/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Dismiss" }));
  expect(await screen.findByText("Nothing to answer yet")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByText("0 threads")).toHaveFocus());
  first.unmount();

  hasText = true;
  status = "new";
  renderInOrganization(<Opportunities />, REVIEWER);
  await user.click(await screen.findByRole("button", { name: /^Actions for/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Dismiss" }));
  const dialog = await screen.findByRole("dialog", { name: "Dismiss this thread?" });
  expect(status).toBe("new");
  await user.click(within(dialog).getByRole("button", { name: "Dismiss and delete text" }));
  await waitFor(() => expect(status).toBe("dismissed"));
  expect(calls.filter(({ method }) => method === "PATCH")).toHaveLength(2);
});

it("assigns a thread to someone who may open it", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /threads": () => listOf(thread),
    "GET /members": () => ({
      items: [
        { user_id: "2", name: "bob@example.com", roles: ["reviewer"] },
        { user_id: "3", name: "analyst@example.com", roles: ["analyst"] },
      ],
      total: 2,
    }),
    "PUT /threads/t1/assignment": () => ({
      ...thread,
      assignee: { user_id: "2", name: "bob@example.com" },
    }),
  });
  renderInOrganization(<Opportunities />, REVIEWER);
  await user.click(await screen.findByRole("button", { name: /^Actions for/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Assign to…" }));
  await screen.findByRole("combobox", { name: "Assign to" });
  await expectNoAccessibilityProblems();
  await user.click(screen.getByRole("combobox", { name: "Assign to" }));
  await screen.findByRole("option", { name: "bob@example.com" });
  expect(screen.queryByRole("option", { name: "analyst@example.com" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "bob@example.com" }));
  await user.click(screen.getByRole("button", { name: "Assign" }));
  expect(await screen.findByText("Assigned to bob@example.com")).toBeInTheDocument();
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ user_id: "2" });
});

it("adds a thread by link and explains a wrong one", async () => {
  const user = userEvent.setup();
  let refuse = true;
  stubBackend({
    "GET /threads": () => listOf(),
    "POST /threads": () =>
      refuse ? refusal(422, "not_a_thread", "This is not a thread") : { ...thread, title: null },
  });
  renderInOrganization(<Opportunities />, OWNER);
  await user.click(screen.getByRole("button", { name: "Add a thread" }));
  const input = screen.getByRole("textbox", { name: "Link to the thread" });
  await user.type(input, "https://example.com");
  await user.click(screen.getByRole("button", { name: "Add thread" }));
  await waitFor(() => expect(input).toHaveAccessibleDescription("This is not a thread."));
  await expectNoAccessibilityProblems();

  refuse = false;
  await user.click(screen.getByRole("button", { name: "Add thread" }));
  await waitFor(() =>
    expect(push).toHaveBeenCalledWith(`/organizations/${ORGANIZATION_ID}/opportunities/t1`),
  );
});

it("hides what a role may not do", async () => {
  const calls = stubBackend({ "GET /threads": () => listOf(thread) });
  const publisher = renderInOrganization(<Opportunities />, PUBLISHER);
  await screen.findByText("1 thread");
  expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add a thread" })).not.toBeInTheDocument();
  publisher.unmount();

  calls.length = 0;
  for (const page of [<Opportunities key="o" />, <RankingThreads key="r" />, <FreshThreads key="f" />]) {
    const analyst = renderInOrganization(page, ["view_analytics"]);
    expect(screen.getByText("Your role cannot see threads")).toBeInTheDocument();
    analyst.unmount();
  }
  expect(calls).toEqual([]);
});

/** Without the requests of the scan controls above the list. */
function threadCalls(calls: ReturnType<typeof stubBackend>) {
  return calls.filter(({ path }) => path === "/threads");
}

it("shows positions, changes, new and dropped threads, and the history", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /threads": () =>
      listOf(
        thread,
        {
          ...thread,
          id: "t2",
          title: "Newcomer",
          previous_google_position: null,
          entered_top_ten_at: ago(24),
          entered_top_ten_query: "best inbox reddit",
        },
        { ...thread, id: "t3", title: "Gone", google_position: null, previous_google_position: 4 },
      ),
    "GET /threads/t1": () => details,
  });
  renderInOrganization(<RankingThreads />, PUBLISHER);

  const [risen, newcomer, gone] = await screen.findAllByRole("listitem");
  expect(threadCalls(calls)[0].query).toMatchObject({ feed: "ranking", sort: "position" });
  expect(risen).toHaveTextContent("Google position 2Up 3");
  expect(risen).not.toHaveTextContent("New in top 10");
  expect(newcomer).toHaveTextContent("New in top 10");
  expect(gone).toHaveTextContent("Dropped off Google’s first page, was 4");

  await user.click(within(risen).getByRole("button", { name: /^Position history/ }));
  const history = await within(risen).findByRole("table", { name: "Positions for best inbox reddit" });
  const rows = within(history).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    "Dec 28, 20262",
    "Dec 21, 2026Not on page one",
    "Dec 14, 20265",
  ]);
  await expectNoAccessibilityProblems();
});

it("never shows a Google position in the fresh list", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /threads": () => listOf(thread, { ...thread, id: "t2", posted_at: null }),
  });
  renderInOrganization(<FreshThreads />, OWNER);
  const [dated, undated] = await screen.findAllByRole("listitem");
  expect(threadCalls(calls)[0].query).toMatchObject({ feed: "fresh", posted_within_days: "7", sort: "posted" });
  expect(dated).toHaveTextContent("Posted 5 hours ago");
  expect(undated).toHaveTextContent("Date unknown");
  expect(screen.queryByText(/position|first page/i)).not.toBeInTheDocument();

  await choose(user, "Posted", "Past day");
  await waitFor(() => expect(threadCalls(calls).at(-1)?.query.posted_within_days).toBe("1"));
  await user.click(screen.getByRole("combobox", { name: "Sort by" }));
  expect(await screen.findAllByRole("option")).toHaveLength(3);
});

it("shows one opportunity with its score, positions and links", async () => {
  stubBackend({ "GET /threads/t1": () => details, "GET /threads/t1/text": noText });
  const { container } = renderInOrganization(<Opportunity threadId="t1" />, PUBLISHER);

  expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Best <b>inbox</b>?");
  const reddit = screen.getByRole("link", { name: /Open on Reddit/ });
  expect(reddit).toHaveAttribute("href", thread.url);
  expect(reddit.getAttribute("rel")).toContain("noopener");
  expect(screen.getByRole("link", { name: "Write a reply" })).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/replies/t1`,
  );
  expect(screen.getByText("They ask which <i>inbox</i> to buy.")).toBeInTheDocument();
  const breakdown = screen.getByRole("table", { name: "Score breakdown" });
  expect(within(breakdown).getByRole("row", { name: /Search visibility/ })).toHaveTextContent(
    "Unknown100",
  );
  expect(screen.getByRole("table", { name: "Positions for best inbox reddit" })).toBeInTheDocument();
  expect(await screen.findByText(/Nobody has added it yet/)).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  // Nothing may be loaded from Reddit or from what a thread says.
  expect(container.querySelector("img, iframe, script, link, video")).toBeNull();
  await expectNoAccessibilityProblems();
});

it("saves pasted text, follows its scoring and deletes it", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  let saved: typeof text | null = null;
  let deleted = false;
  const calls = stubBackend({
    "GET /threads/t1": () =>
      saved || deleted
        ? {
            ...details,
            score: {
              ...score,
              based_on: "full_text",
              total: 88,
              reason: deleted ? null : score.reason,
            },
          }
        : details,
    "GET /threads/t1/text": () => saved ?? noText(),
    "PUT /threads/t1/text": () => {
      saved = text;
      return { ...text, job_run_id: "j1" };
    },
    "DELETE /threads/t1/text": () => {
      saved = null;
      deleted = true;
      return new Response(null, { status: 204 });
    },
    "GET /job-runs/j1": () => ({
      id: "j1",
      kind: "score_added_text",
      status: "succeeded",
      step: null,
      done: null,
      total: null,
      error: null,
      started_by: "1",
      result_id: null,
      created_at: ago(0),
      started_at: ago(0),
      finished_at: ago(0),
    }),
  });
  renderInOrganization(<Opportunity threadId="t1" />, REVIEWER);

  await user.click(await screen.findByRole("button", { name: "Save text" }));
  expect(await screen.findByText("Paste the text of the post.")).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: "Post" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Save text" }));

  expect(await screen.findByRole("region", { name: "Post" })).toHaveTextContent(text.post);
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ post: "Hello", comments: "" });
  expect(screen.getByText(/deleted automatically on Mar 20, 2027/)).toBeInTheDocument();
  expect(await screen.findByText("Done. The score is up to date.")).toBeInTheDocument();
  expect(await screen.findByText("88")).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await user.click(screen.getByRole("button", { name: "Delete" }));
  await user.click(await screen.findByRole("button", { name: "Delete text" }));
  expect(await screen.findByRole("textbox", { name: "Post" })).toHaveValue("");
  expect(await screen.findByText(/explanation was deleted together with/)).toBeInTheDocument();
  expect(screen.queryByText(score.reason)).not.toBeInTheDocument();
});

it("says that a dismissed thread keeps no text, and restores it", async () => {
  const user = userEvent.setup();
  let status = "dismissed";
  stubBackend({
    "GET /threads/t1": () => ({ ...details, status, score: null }),
    "GET /threads/t1/text": noText,
    "PATCH /threads/t1": () => {
      status = "new";
      return { ...thread, status };
    },
  });
  renderInOrganization(<Opportunity threadId="t1" />, OWNER);
  await user.click(await screen.findByRole("button", { name: "Restore" }));
  expect(await screen.findByRole("textbox", { name: "Post" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Write a reply" })).toBeInTheDocument();
  expect(screen.getByText(/Not scored yet/)).toBeInTheDocument();
});

it("says so when there is no such thread", async () => {
  stubBackend({
    "GET /threads/t1": () => refusal(404, "not_found", "This thread was not found."),
  });
  renderInOrganization(<Opportunity threadId="t1" />, OWNER);
  expect(
    await screen.findByRole("heading", { level: 1, name: "This thread was not found" }),
  ).toBeInTheDocument();
});
