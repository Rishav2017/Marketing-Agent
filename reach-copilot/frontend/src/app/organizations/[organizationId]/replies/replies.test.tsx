import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { countWords } from "./[threadId]/count-words";
import { splitBySource } from "./[threadId]/draft-text";
import { Studio } from "./[threadId]/studio";
import { Replies } from "./replies";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  ...(await import("@/test/address-bar")),
}));

const REVIEWER: Permission[] = ["view_work", "edit_drafts", "approve_drafts"];
const PUBLISHER: Permission[] = ["view_work", "publish_replies"];
const AT = "2026-12-20T10:00:00Z";

const thread = {
  id: "t1",
  url: "https://www.reddit.com/r/SaaS/comments/abc1/",
  community: "SaaS",
  title: "Which help desk?",
  snippet: null,
  posted_at: AT,
  status: "new",
  google_position: 3,
  google_position_checked_at: AT,
  score: {
    total: 72,
    is_opportunity: true,
    intent_type: "looking_to_buy",
    reason: "They ask for a tool.",
    based_on: "full_text",
  },
};
const text = { post: "Email is a <b>mess</b>.", comments: null, added_at: AT, delete_at: AT };
const SENTENCE = "Zentro costs $15 per seat.";
const revision = {
  id: "r1",
  number: 2,
  change: "edited",
  text: `Write down your needs. ${SENTENCE}`,
  sources: [{ sentence: SENTENCE, passages: ["p1"] }],
  problems: [],
  created_by_email: "bob@example.com",
  model: null,
  created_at: AT,
  check: {
    word_count: 9,
    results: [
      { check: "links", status: "pass", code: "ok", message: "No links." },
      { check: "word_count", status: "needs_revision", code: "too_few_words", message: "Too short." },
    ],
  },
  verification: {
    result: {
      outcome: "blocked",
      failed_checks: [
        {
          check: "grounding",
          outcome: "blocked",
          reason: "Your knowledge base does not say this.",
          sentences: [SENTENCE],
        },
      ],
    },
    is_current: true,
    checked_at: AT,
  },
};
const answer = { id: "d1", kind: "answer", revision, run_id: null };
const comparison = {
  id: "d2",
  kind: "comparison",
  revision: { ...revision, id: "r2", text: "Compare two options.", sources: [], verification: null },
  run_id: null,
};
const poster = { id: "w1", name: "Ann", reddit_username: "ann_acme", disclosure: "I work at Acme." };
const reply = {
  missing: [] as object[],
  policy: {
    mode: "draft",
    reason: "AI drafts are allowed.",
    last_reviewed_at: AT,
    may_mention_product: true,
    links_allowed: false,
    always_disclose: true,
    promotional_thread: null,
    conditions: ["Only if someone asks for a tool."],
  },
  limits: { min_words: 80, max_words: 250 },
  in_promotional_thread: false,
  poster,
  posters: [poster],
  product_mention: { allowed: false, reason: "It does not fit the question." },
  findings: {
    question: "Which help desk suits a small team?",
    question_quote: "Email is a <b>mess</b>.",
    pain_point: null,
    pain_point_quote: null,
    points_to_cover: ["Start from needs."],
    relevant_facts: [{ passage_id: "p1", why: "It states the price." }],
    recommended_approach: "Answer plainly.",
  },
  passages: [
    {
      id: "p1",
      source_name: "Pricing",
      heading: "Plans",
      page: null,
      text: "Zentro is $15 per seat.",
      is_current: true,
    },
  ],
  drafts: [answer, comparison] as object[],
  run_id: null as string | null,
};
const nothingSubmitted = {
  drafts: [
    { draft_id: "d1", state: "drafted", blocked_by: [{ code: "x", message: "Correct what it found." }] },
    { draft_id: "d2", state: "verified", blocked_by: [] },
  ],
  current: null as object | null,
  last_closed: null as object | null,
  daily_limit: { limit: 3, remaining: 2 },
};
const request = {
  id: "q1",
  draft_id: "d2",
  revision_number: 2,
  status: "pending",
  submitted_at: AT,
  submitted_by_email: "bob@example.com",
  approved_at: null,
  approved_by_email: null,
  poster: null,
  opened_at: null,
  published_at: null,
  comment: null,
  end_reason: null,
  closed_at: null,
  closed_by_email: null,
};
const pending = { ...nothingSubmitted, current: { ...request, blocked_by: [] } };
const run = {
  id: "j1",
  kind: "rewrite_draft",
  status: "running",
  step: "writing_drafts",
  done: null,
  total: null,
  error: null,
  started_by: null,
  result_id: null,
  created_at: AT,
  started_at: AT,
  finished_at: null,
};

let wide: boolean;
let resized: (() => void)[];
beforeEach(() => {
  wide = true;
  resized = [];
  vi.stubGlobal("matchMedia", () => ({
    matches: wide,
    addEventListener: (_: string, listener: () => void) => resized.push(listener),
    removeEventListener: () => {},
  }));
  // The page then asks for a job's state every few seconds.
  vi.stubGlobal(
    "EventSource",
    class {
      static CLOSED = 2;
      addEventListener() {}
      close() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(() => window.history.replaceState(null, "", "/"));
});

const PATH = "/threads/t1/reply";
type Answers = Parameters<typeof stubBackend>[0];

function show(permissions: Permission[], answers: Answers = {}) {
  const calls = stubBackend({
    "GET /threads/t1": () => thread,
    "GET /threads/t1/text": () => text,
    [`GET ${PATH}`]: () => reply,
    [`GET ${PATH}/workflow`]: () => nothingSubmitted,
    "GET /job-runs/j1": () => run,
    ...answers,
  });
  renderInOrganization(<Studio threadId="t1" />, permissions);
  return { sent: () => calls.filter(({ method }) => method !== "GET") };
}

async function card(name: string) {
  return within((await screen.findByRole("heading", { name, level: 3 })).closest("section")!);
}

it("shows the thread, the research, the rules and both drafts side by side as plain text", async () => {
  show(REVIEWER);
  const direct = await card("Direct answer");
  expect(await screen.findByRole("region", { name: "Original post" })).toHaveTextContent(
    "Email is a <b>mess</b>.",
  );
  expect(screen.getByText("Which help desk suits a small team?")).toBeInTheDocument();
  expect(screen.getByText("Only if someone asks for a tool.")).toBeInTheDocument();
  expect(screen.getByText("I work at Acme.")).toBeInTheDocument();
  expect(screen.getByText("The AI does not name your product")).toBeInTheDocument();
  expect(screen.getByText("It does not fit the question.")).toBeInTheDocument();

  expect(direct.getByText("Blocked")).toBeInTheDocument();
  expect(direct.getByText("Claim without a source")).toBeInTheDocument();
  expect(direct.getByText("Your knowledge base does not say this.")).toBeInTheDocument();
  expect(direct.getByText("Pricing · Plans")).toBeInTheDocument();
  expect((await card("Comparison")).getByText("Compare two options.")).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("says so when the AI's explanation went with the thread's text", async () => {
  const score = { ...thread.score, reason: null };
  show(REVIEWER, { "GET /threads/t1": () => ({ ...thread, score }) });
  expect(await screen.findByText(/explanation was deleted together with/)).toBeInTheDocument();
});

it("puts the drafts in tabs on small screens and keeps what is typed in them", async () => {
  wide = false;
  show(REVIEWER);
  await userEvent.click(await screen.findByRole("button", { name: "Edit: Direct answer" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Reply" }), " More.");
  await userEvent.click(screen.getByRole("tab", { name: "Comparison" }));
  expect(screen.getByText("Compare two options.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "Direct answer (not saved)" }));
  expect(screen.getByRole("textbox", { name: "Reply" })).toHaveValue(`${revision.text} More.`);
  await expectNoAccessibilityProblems();
});

it("has the thread, the research with the rules, and the drafts as panels in reading order", async () => {
  show(REVIEWER);
  await card("Direct answer");
  const panel = (name: string) => screen.getByRole("region", { name });
  const names = ["Thread", "Research and rules", "Writing and approval"];
  expect(within(panel(names[0])).getByRole("heading", { name: "Thread" })).toBeInTheDocument();
  for (const name of ["Research", "Rules and posting"]) {
    expect(within(panel(names[1])).getByRole("heading", { name })).toBeInTheDocument();
  }
  expect(within(panel(names[2])).getByRole("heading", { name: "Drafts" })).toBeInTheDocument();
  const inOrder = screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
  expect(inOrder.filter((name) => names.includes(name ?? ""))).toEqual(names);
  // The arrow keys can scroll each one.
  for (const name of names) expect(panel(name)).toHaveAttribute("tabindex", "0");
});

it("keeps what is typed when the width of the window changes", async () => {
  show(REVIEWER);
  await userEvent.click(await screen.findByRole("button", { name: "Edit: Direct answer" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Reply" }), " More.");
  await userEvent.click(screen.getByRole("button", { name: "Replace the text" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Text of the post" }), "!");
  for (const next of [false, true]) {
    wide = next;
    act(() => resized.forEach((tell) => tell()));
    expect(screen.queryAllByRole("tab")).toHaveLength(next ? 0 : 3);
    expect(screen.queryAllByRole("region", { name: "Thread" })).toHaveLength(next ? 1 : 0);
    expect(screen.getByRole("textbox", { name: "Reply" })).toHaveValue(`${revision.text} More.`);
    expect(screen.getByRole("textbox", { name: "Text of the post" })).toHaveValue(`${text.post}!`);
  }
});

it("says on each draft when it can be copied", async () => {
  show(REVIEWER, {
    [`GET ${PATH}/workflow`]: () => ({
      ...nothingSubmitted,
      current: { ...request, status: "approved", approved_at: AT, blocked_by: [] },
    }),
  });
  expect(await (await card("Comparison")).findByText(/^Approved\. Its publisher can copy it/)).toBeInTheDocument();
  expect((await card("Direct answer")).getByText(/once it is approved/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /copy/i })).not.toBeInTheDocument();
});

it("links everything that is missing to the page that fixes it", async () => {
  const missing = ["thread_text", "policy", "community", "poster"].map((code) => ({
    code,
    message: `Message ${code}`,
    stops_research: true,
    stops_writing: true,
  }));
  show([...REVIEWER, "manage_discovery", "manage_team"], {
    "GET /threads/t1/text": () => refusal(404, "no_thread_text", "None"),
    [`GET ${PATH}`]: () => ({
      ...reply,
      missing,
      findings: null,
      drafts: [],
      poster: null,
      posters: [],
    }),
  });
  const root = `/organizations/${ORGANIZATION_ID}`;
  const link = async (name: string) => (await screen.findByRole("link", { name })).getAttribute("href");
  expect(await link("Add the text")).toBe("#thread-text");
  expect(await link("Open the rules of r/SaaS")).toBe(`${root}/policies/saas`);
  expect(await link("Add the thread again by its full link")).toBe(`${root}/opportunities`);
  expect(screen.getAllByRole("link", { name: "Set up a posting identity" })[0]).toHaveAttribute(
    "href",
    `${root}/settings/identities`,
  );
  expect(await screen.findByRole("textbox", { name: "Text of the post" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Research/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Write your own reply" })).not.toBeInTheDocument();
});

it("saves pasted text", async () => {
  let saved = false;
  const { sent } = show(REVIEWER, {
    "GET /threads/t1/text": () => (saved ? text : refusal(404, "no_thread_text", "None")),
    "PUT /threads/t1/text": () => {
      saved = true;
      return text;
    },
  });
  await userEvent.type(await screen.findByRole("textbox", { name: "Text of the post" }), "Help?");
  await userEvent.click(screen.getByRole("button", { name: "Save the text" }));
  expect(await screen.findByRole("region", { name: "Original post" })).toBeInTheDocument();
  expect(sent()[0].body).toEqual({ post: "Help?", comments: "" });
});

it("shows a conflict instead of overwriting, and saves only after a decision", async () => {
  const newer = { ...revision, number: 3, text: "Bob's newer text." };
  let current: object = revision;
  const { sent } = show(REVIEWER, {
    [`GET ${PATH}`]: () => ({ ...reply, drafts: [{ ...answer, revision: current }] }),
    [`POST ${PATH}/drafts/d1/revisions`]: ({ body }) => {
      if ((body as { based_on: number }).based_on === 2) {
        current = newer;
        return refusal(409, "draft_changed", "Someone saved a newer version.");
      }
      current = { ...revision, number: 4, text: "My text" };
      return { draft_id: "d1", revision: { number: 4 }, run };
    },
  });
  await userEvent.click(await screen.findByRole("button", { name: "Edit: Direct answer" }));
  const input = screen.getByRole("textbox", { name: "Reply" });
  await userEvent.clear(input);
  await userEvent.type(input, "My text");
  expect(screen.getByText(/^2 words\. Aim for 80 to 250/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Save and check" }));

  expect(await screen.findByText("bob@example.com saved version 3 while you were writing.")).toBeVisible();
  expect(screen.getByRole("region", { name: "Version 3" })).toHaveTextContent("Bob's newer text.");
  expect(input).toHaveValue("My text");
  expect(screen.getByRole("button", { name: "Save and check" })).toBeDisabled();

  await userEvent.click(screen.getByRole("button", { name: "Keep my text" }));
  await userEvent.click(screen.getByRole("button", { name: "Save and check" }));
  await waitFor(() => expect(input).not.toBeInTheDocument());
  expect(sent().map(({ body }) => body)).toEqual([
    { text: "My text", based_on: 2 },
    { text: "My text", based_on: 3 },
  ]);
});

it("asks before leaving with unsaved text", async () => {
  show(REVIEWER);
  const leaves = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  await userEvent.click(await screen.findByRole("button", { name: "Add your experience: Comparison" }));
  expect(leaves()).toBe(true);
  await userEvent.type(screen.getByRole("textbox", { name: "Your own experience" }), "We moved.");
  expect(leaves()).toBe(false);
});

it("sends the version on screen when the AI should rewrite, and shows its progress", async () => {
  let runId: string | null = null;
  const { sent } = show(REVIEWER, {
    [`GET ${PATH}`]: () => ({ ...reply, drafts: [{ ...answer, run_id: runId }, comparison] }),
    [`POST ${PATH}/drafts/d1/rewrite`]: () => {
      runId = "j1";
      return run;
    },
  });
  await userEvent.click(await screen.findByRole("button", { name: "Rewrite with AI: Direct answer" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Casual" }));
  expect(await screen.findByText(/^Writing\./)).toBeInTheDocument();
  expect(sent()[0].body).toEqual({ action: "change_tone", tone: "casual", based_on: 2 });
  expect(screen.getByRole("button", { name: "Rewrite with AI: Comparison" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Prepare again" })).toBeDisabled();
});

it("lets only a person write where AI writing is banned", async () => {
  show(REVIEWER, {
    [`GET ${PATH}`]: () => ({
      ...reply,
      missing: [
        { code: "human_written_only", message: "A person must.", stops_research: false, stops_writing: false },
      ],
      findings: null,
      drafts: [],
    }),
  });
  expect(await screen.findByText("The AI cannot write drafts here")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Research" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Write your own reply" })).toBeEnabled();
});

it("submits a verified draft and says what stops the other one", async () => {
  let workflow = nothingSubmitted;
  const { sent } = show(REVIEWER, {
    [`GET ${PATH}/workflow`]: () => workflow,
    [`POST ${PATH}/requests`]: () => (workflow = pending),
  });
  const blocked = await screen.findByRole("button", { name: "Submit for approval: Direct answer" });
  expect(blocked).toBeDisabled();
  expect(screen.getByText("Correct what it found.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Submit for approval: Comparison" }));
  expect(await screen.findByText("Waiting for approval")).toBeInTheDocument();
  expect(sent()[0].body).toEqual({ draft_id: "d2", based_on: 2 });
  expect(screen.getByText(/A new version, also one by the AI, ends that/)).toBeInTheDocument();
  expect(screen.getByText(/This ends the submission or approval/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Submit for approval/ })).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("lets a reviewer approve, or send back with a comment", async () => {
  const { sent } = show(REVIEWER, {
    [`GET ${PATH}/workflow`]: () => pending,
    [`POST ${PATH}/requests/q1/approve`]: () => refusal(409, "daily_limit", "The limit is reached"),
    [`POST ${PATH}/requests/q1/send-back`]: () => ({
      ...nothingSubmitted,
      last_closed: { ...request, status: "sent_back", comment: "Shorter.", closed_at: AT },
    }),
  });
  await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
  expect(await screen.findByText("The limit is reached.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Send back" }));
  const dialog = within(await screen.findByRole("dialog"));
  await userEvent.type(dialog.getByRole("textbox"), "Shorter.");
  await userEvent.click(dialog.getByRole("button", { name: "Send back" }));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1].body).toEqual({ comment: "Shorter." });
});

it("shows a publisher everything and lets them change nothing", async () => {
  show(PUBLISHER, { [`GET ${PATH}/workflow`]: () => pending });
  await card("Direct answer");
  expect(await screen.findByText("Waiting for approval")).toBeInTheDocument();
  for (const name of [/^Edit/, /experience/, /AI/, /Approve/, /Send back/, /Check now/, /Prepare/]) {
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  }
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

it("lists the reply work, filters it and shows what waits for approval", async () => {
  const item = {
    thread_id: "t1",
    title: "Which help desk?",
    url: thread.url,
    community: "SaaS",
    state: "verified",
    drafts: 2,
    last_worked_on_at: AT,
  };
  const calls = stubBackend({
    "GET /replies": ({ query }) => (query.state ? { items: [], total: 0 } : { items: [item], total: 1 }),
    "GET /reply-requests": () => ({
      items: [{ ...request, thread_id: "t2", thread_title: "Another one", community: "SaaS" }],
      total: 1,
    }),
  });
  renderInOrganization(<Replies />, REVIEWER);
  const link = await screen.findByRole("link", { name: "Which help desk?" });
  expect(link).toHaveAttribute("href", `/organizations/${ORGANIZATION_ID}/replies/t1`);
  expect(link.closest("tr")).toHaveTextContent("Verified");
  expect(await screen.findByText("Waiting for your approval (1)")).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await userEvent.click(screen.getByRole("combobox", { name: "State" }));
  await userEvent.click(await screen.findByRole("option", { name: "Approved" }));
  expect(await screen.findByText("No reply matches")).toBeInTheDocument();
  expect(calls.at(-1)?.query.state).toBe("approved");
  expect(window.location.search).toBe("?state=approved");
});

it("opens the list that the address asks for, and keeps the search in it", async () => {
  const calls = stubBackend({ "GET /replies": () => ({ items: [], total: 60 }) });
  const asked = () => calls.at(-1)?.query;
  act(() => window.history.replaceState(null, "", "/?state=approved&q=desk&page=2"));
  renderInOrganization(<Replies />, PUBLISHER);
  expect(await screen.findByText("No reply matches")).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "State" })).toHaveTextContent("Approved");
  expect(asked()).toMatchObject({ state: "approved", search: "desk", page: "2" });

  const search = screen.getByRole("searchbox", { name: "Search" });
  expect(search).toHaveValue("desk");
  await userEvent.clear(search);
  await userEvent.type(search, "crm");
  await waitFor(() => expect(window.location.search).toBe("?state=approved&q=crm"));
  await waitFor(() => expect(asked()).toMatchObject({ search: "crm", page: "1" }));

  act(() => window.history.replaceState(null, "", "/?state=unheard-of&page=-3"));
  await waitFor(() => expect(asked()).toMatchObject({ page: "1" }));
  expect(asked()?.state).toBeUndefined();
});

it("hides the work from roles that may not see it", () => {
  const calls = stubBackend({});
  renderInOrganization(<Replies />, ["view_analytics"]);
  renderInOrganization(<Studio threadId="t1" />, ["view_analytics"]);
  expect(screen.getAllByText("Your role cannot see replies")).toHaveLength(2);
  expect(calls).toEqual([]);
});

it.each([
  ["well-known don't and/or 3.5% Node.js", 5],
  ["One, two \u{1f44d} & - three...four--five", 5],
  ["Before [Add your own experience here] after", 2],
  ["zero\u200bwidth", 1],
  ["日本", 2],
])("counts the words of %j like the backend", (words, count) => {
  expect(countWords(words)).toBe(count);
});

it("numbers each passage once, in the order the reply uses them", () => {
  const { parts, passages } = splitBySource("B says. Then A says.", [
    { sentence: "Then A says.", passages: ["a", "b"] },
    { sentence: "B says.", passages: ["b"] },
    { sentence: "Gone.", passages: ["c"] },
  ]);
  expect(passages).toEqual(["b", "a"]);
  expect(parts.map(({ numbers }) => numbers)).toEqual([[1], [], [2, 1]]);
});
