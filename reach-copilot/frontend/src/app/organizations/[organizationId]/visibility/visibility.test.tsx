import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { Visibility } from "./visibility";
import { allWeeksBetween, weekLabel, weekStart } from "./weeks";

// Whole pages are slow to draw in jsdom on a busy computer.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 8000 });

const WEEK = "2026-W53";
const BEFORE = "2026-W51";

function aWeek(changes = {}) {
  return {
    week: WEEK,
    questions: 5,
    answered: 4,
    failed: 1,
    pending: 0,
    brand_mentions: 1,
    mention_rate: 0.25,
    share: { brand_mentions: 1, all_mentions: 4, share: 0.25 },
    competitors: [{ name: "Rival", mentions: 3, answers: 4, mention_rate: 0.75 }],
    change: { since_week: BEFORE, questions: 3, rate_before: 0.5, rate_now: 0.25, difference: -0.25 },
    ...changes,
  };
}

const noData = {
  answered: 0,
  failed: 5,
  brand_mentions: 0,
  mention_rate: null,
  share: null,
  competitors: [],
  change: null,
};

const anAnswer = {
  id: "a1",
  engine: "chatgpt",
  week: WEEK,
  question: "Which CRM is best?",
  status: "answered",
  asked_at: "2026-12-28T10:00:00Z",
  model: "m-1",
  answer: "<img src=x onerror=alert(1)> **Rival** is best.",
  error: null,
  brand_mentioned: false,
  brand_position: null,
  brand_sentiment: "none" as string | null,
  competitors: [
    { name: "Rival", mentioned: true, position: 1 },
    { name: "Other", mentioned: false, position: null },
  ],
  sources: [],
  citation_marks: [] as object[],
  searched_web: true as boolean | null,
};

const aSource = {
  url: "https://www.reddit.com/r/SaaS/comments/abc123/",
  domain: "reddit.com",
  own_site: false,
  thread_platform: "reddit",
  thread_external_id: "abc123",
  community: "SaaS",
  answers: 2,
  first_week: WEEK,
};

type Reply = unknown | ((body: unknown, url: URL) => unknown);
let replies: Record<string, Reply>;
let requests: { call: string; query: Record<string, string>; body: unknown }[];

const page = (items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 25 });
const failure = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message, request_id: "r-1" } }, { status });

beforeEach(() => {
  requests = [];
  replies = {
    "GET /engines": {
      engines: [
        {
          engine: "chatgpt",
          weeks: [aWeek({ week: BEFORE, mention_rate: 0.5, brand_mentions: 2, change: null }), aWeek()],
        },
        { engine: "gemini", weeks: [aWeek(noData)] },
      ],
    },
    "GET /questions": page([
      { id: "q1", text: "Which CRM is best?", active: true },
      { id: "q2", text: "Rival alternatives?", active: false },
    ]),
    "GET /answers": page([anAnswer]),
    "GET /sources": page([aSource]),
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const url = new URL(address, "http://localhost");
    const path = url.pathname.replace(`/api/v1/organizations/${ORGANIZATION_ID}/visibility`, "");
    const call = `${init.method} ${path}`;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    requests.push({ call, query: Object.fromEntries(url.searchParams), body });
    const reply = replies[call];
    if (reply === undefined) return failure(404, "not_found", `No reply for ${call}.`);
    const answer = typeof reply === "function" ? reply(body, url) : reply;
    if (answer instanceof Response) return answer;
    return answer === null ? new Response(null, { status: 204 }) : Response.json(answer);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const show = (...permissions: Permission[]) =>
  renderInOrganization(<Visibility />, ["view_analytics", ...permissions]);
const card = async (name: string) =>
  (await screen.findByRole("heading", { level: 3, name })).closest("section")!;
const sent = (call: string) => requests.filter((request) => request.call === call);

it("shows each engine apart, and no data instead of 0%", async () => {
  show();
  const chatgpt = within(await card("ChatGPT"));
  expect(chatgpt.getByText("Your brand is in 1 of 4 answers.")).toBeInTheDocument();
  expect(chatgpt.getByText("Your share of all mentions is 25% (1 of 4).")).toBeInTheDocument();
  expect(chatgpt.getByText("1 failed")).toBeInTheDocument();
  expect(chatgpt.getByText(/^Down 25 points/)).toHaveTextContent(
    "Down 25 points since the week of 14 Dec 2026, on the 3 questions answered both times",
  );
  expect(chatgpt.getByRole("row", { name: /Rival.*75%.*3 of 4 answers/ })).toBeInTheDocument();

  const gemini = within(await card("Gemini"));
  expect(gemini.getByText("No data")).toBeInTheDocument();
  expect(gemini.getByText("5 failed")).toBeInTheDocument();
  expect(gemini.queryByText("0%")).toBeNull();

  // The week in between was not checked.
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuemax", "3");
  expect(screen.getByRole("slider")).toHaveAttribute(
    "aria-valuetext",
    "Week of 28 Dec 2026; ChatGPT 25%, 1 of 4 answers; Gemini No data",
  );
  expect(screen.getByText("Each check is one sample.")).toBeInTheDocument();
  await screen.findAllByText("Not mentioned");
  await expectNoAccessibilityProblems();
});

it("shows the stored answers behind a number as plain text", async () => {
  const { container } = show();
  await userEvent.click(
    within(await card("ChatGPT")).getByRole("button", { name: /3 questions without you/ }),
  );
  expect(screen.getByRole("region", { name: "Behind the numbers" })).toHaveFocus();
  expect(sent("GET /answers").at(-1)?.query).toMatchObject({
    engine: "chatgpt",
    week: WEEK,
    brand_mentioned: "false",
  });

  await userEvent.click((await screen.findAllByText("Which CRM is best?"))[0]);
  expect(screen.getByText(anAnswer.answer)).toBeInTheDocument();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByText("Competitors named").nextElementSibling).toHaveTextContent(/^Rival$/);
});

it("links the places in an answer that cite a source, and skips marks that do not fit", async () => {
  const page1 = { ...aSource, url: "https://example.org/a", domain: "example.org", thread_platform: null };
  replies["GET /answers"] = page([
    {
      ...anAnswer,
      answer: "\u{1F600}\u{1F600} Try <b>Rival</b> [1] today [2].",
      sources: [page1, { ...page1, url: "javascript:alert(1)" }],
      citation_marks: [
        { source: 1, start: 20, end: 23 },
        { source: 1, start: 21, end: 25 }, // overlaps
        { source: 2, start: 30, end: 33 }, // not a web address
        { source: 3, start: 0, end: 2 }, // no such source
        { source: 0, start: 0, end: 2 },
        { source: 1, start: 30, end: 900 }, // past the end
        { source: 1, start: -2, end: 2 },
        { source: 1, start: 5, end: 5 },
        { source: 1, start: 2, end: 3 }, // only a space
      ],
    },
  ]);
  show();
  await userEvent.click((await screen.findAllByText("Which CRM is best?"))[0]);
  const text = screen.getByRole("region", { name: "Answer to: Which CRM is best?" });
  const link = within(text).getByRole("link");
  expect(link).toHaveAccessibleName(/^\[1\] ?\(source 1, example\.org, opens in a new tab\)$/);
  expect(link).toHaveAttribute("href", "https://example.org/a");
  expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
  link.querySelector(".sr-only")!.remove();
  expect(text).toHaveTextContent("\u{1F600}\u{1F600} Try <b>Rival</b> [1] today [2].");
  expect(text.querySelector("b")).toBeNull();
});

it("says when an engine answered from memory, but not when it is unknown", async () => {
  const memory = "Answered from memory, without searching the web.";
  replies["GET /answers"] = page([
    anAnswer,
    { ...anAnswer, id: "a2", question: "Memory?", searched_web: false },
    { ...anAnswer, id: "a3", question: "Unknown?", searched_web: null },
  ]);
  show();
  expect(within(await card("Gemini")).getByText(memory)).toBeInTheDocument();
  expect(within(await card("ChatGPT")).queryByText(memory)).toBeNull();
  const details = within(screen.getByRole("region", { name: "Behind the numbers" }));
  const label = await details.findByText(memory);
  expect(label.closest("li")).toHaveTextContent("Memory?");
});

it("says that a text was deleted and that the numbers stay", async () => {
  replies["GET /answers"] = page([
    { ...anAnswer, answer: null, answer_deleted_at: "2027-02-01T00:00:00Z" },
  ]);
  show();
  await userEvent.click((await screen.findAllByText("Which CRM is best?"))[0]);
  expect(screen.getByText(/text of this answer was deleted.*The numbers stay\./)).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /^Answer to/ })).toBeNull();
  expect(screen.getByText("Competitors named").nextElementSibling).toHaveTextContent("Rival");
});

it.each([
  ["positive", "Positive"],
  ["neutral", "Neutral"],
  ["negative", "Negative"],
  [null, "Could not be judged"],
])("shows the tone %s in words", async (brand_sentiment, words) => {
  replies["GET /answers"] = page([{ ...anAnswer, brand_mentioned: true, brand_sentiment }]);
  show();
  const label = await screen.findByText("Tone about your brand, judged by AI");
  expect(label.nextElementSibling).toHaveTextContent(words);
});

it("shows no tone when the brand is not mentioned", async () => {
  show();
  await screen.findAllByText("Which CRM is best?");
  expect(screen.queryByText(/Tone about/)).toBeNull();
});

it("shows why an answer failed", async () => {
  replies["GET /answers"] = page([
    { ...anAnswer, status: "failed", answer: null, brand_mentioned: null, competitors: null, error: "gemini: timed out" },
  ]);
  show();
  await userEvent.click(within(await card("Gemini")).getByRole("button", { name: /See what failed/ }));
  expect(await screen.findByText("gemini: timed out")).toBeInTheDocument();
  expect(sent("GET /answers").at(-1)?.query).toMatchObject({ engine: "gemini", status: "failed" });
});

it("shows new sources and tells Reddit threads apart", async () => {
  replies["GET /sources"] = page([
    aSource,
    { ...aSource, url: "javascript:alert(1)", thread_platform: null, community: null },
  ]);
  show();
  await userEvent.click(await screen.findByRole("tab", { name: "Cited sources" }));
  expect(await screen.findByText("Reddit thread in r/SaaS")).toBeInTheDocument();
  expect(screen.getByText("Web page")).toBeInTheDocument();
  expect(sent("GET /sources").at(-1)?.query).toMatchObject({ engine: "chatgpt", new: "true" });
  const links = screen.getAllByRole("link");
  expect(links).toHaveLength(1);
  expect(links[0]).toHaveAttribute("rel", expect.stringContaining("noopener"));
});

it("follows a check until it is finished", async () => {
  const engines = (changes: object) => ({ engines: [{ engine: "chatgpt", weeks: [aWeek(changes)] }] });
  replies["GET /engines"] = { engines: [] };
  replies["POST /runs"] = () => {
    replies["GET /engines"] = engines({ ...noData, failed: 0, pending: 5 });
    return Response.json({ week: WEEK, answered: 0, failed: 0, pending: 5 }, { status: 202 });
  };
  show("manage_discovery");
  expect(await screen.findByText("Nothing has been checked yet")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Check now" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Check now" }));

  expect(await screen.findByText("Asking the engines. 0 of 5 done.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Checking" })).toBeDisabled();
  replies["GET /engines"] = engines({});
  expect(await screen.findByText("The check is finished")).toBeInTheDocument();
  expect(screen.queryByText(/Asking the engines/)).toBeNull();
});

it("says why a check did not start", async () => {
  replies["POST /runs"] = () => failure(409, "brand_missing", "Add your company name first.");
  show("manage_discovery");
  await waitFor(() => expect(screen.getByRole("button", { name: "Check now" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Check now" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Add your company name first.");
});

it("offers a retry when the results cannot be loaded", async () => {
  const good = replies["GET /engines"];
  replies["GET /engines"] = () => failure(403, "forbidden", "No access.");
  show();
  const retry = await screen.findByRole("button", { name: "Try again" });
  replies["GET /engines"] = good;
  await userEvent.click(retry);
  expect(await card("ChatGPT")).toBeInTheDocument();
});

it("lets others read the questions but not change them", async () => {
  show();
  await userEvent.click(await screen.findByRole("tab", { name: "Questions (2)" }));
  expect(await screen.findByText("Rival alternatives?")).toBeInTheDocument();
  expect(screen.getByText("Paused")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Actions for|Add|Suggest|Check now/ })).toBeNull();
});

it("adds, pauses, edits and removes questions", async () => {
  replies["POST /questions"] = { added: [{ id: "q3", text: "One?", active: true }], already_present: 1 };
  replies["PATCH /questions/q1"] = { id: "q1", text: "Which CRM is best?", active: false };
  replies["DELETE /questions/q1"] = null;
  show("manage_discovery");
  await userEvent.click(await screen.findByRole("tab", { name: "Questions (2)" }));

  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByText("Enter a question.")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("New questions"), " One? {Enter}{Enter}Two?");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("1 question added")).toBeInTheDocument();
  expect(sent("POST /questions")[0].body).toEqual({ items: ["One?", "Two?"] });

  const choose = async (action: string) => {
    await userEvent.click(screen.getByRole("button", { name: "Actions for: Which CRM is best?" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: action }));
  };
  await choose("Pause");
  await waitFor(() => expect(sent("PATCH /questions/q1")[0]?.body).toEqual({ active: false }));

  await screen.findByText("Question paused");
  await choose("Edit");
  const text = await screen.findByLabelText("Question");
  await userEvent.type(text, " Now?");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent("PATCH /questions/q1")[1]?.body).toEqual({ text: "Which CRM is best? Now?" }),
  );

  await screen.findByText("Question saved");
  await choose("Remove");
  await userEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(sent("DELETE /questions/q1")).toHaveLength(1));
});

it("saves only the suggestions that were picked", async () => {
  replies["POST /questions/suggest"] = { questions: ["Best CRM for startups?", "Cheapest CRM?"] };
  replies["POST /questions"] = { added: [{ id: "q3", text: "Cheapest CRM?", active: true }], already_present: 0 };
  show("manage_discovery");
  await userEvent.click(await screen.findByRole("tab", { name: "Questions (2)" }));
  await userEvent.click(screen.getByRole("button", { name: "Suggest questions" }));
  await userEvent.click(await screen.findByRole("checkbox", { name: "Cheapest CRM?" }));
  await expectNoAccessibilityProblems();
  await userEvent.click(screen.getByRole("button", { name: "Add 1" }));
  await waitFor(() => expect(sent("POST /questions")[0]?.body).toEqual({ items: ["Cheapest CRM?"] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("names ISO weeks, also around the new year", () => {
  expect(weekStart("2027-W01").toISOString()).toBe("2027-01-04T00:00:00.000Z");
  expect(weekLabel("2026-W53")).toBe("Week of 28 Dec 2026");
  expect(weekLabel("2025-W01")).toBe("Week of 30 Dec 2024");
  expect(allWeeksBetween(["2027-W01", "2026-W52"])).toEqual(["2026-W52", "2026-W53", "2027-W01"]);
});
