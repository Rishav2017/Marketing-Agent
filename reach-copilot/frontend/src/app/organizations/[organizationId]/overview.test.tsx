import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useOrganization, type Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { Overview } from "./overview";

const RATES = [
  "opportunity_conversion",
  "approval_rate",
  "publishing_rate",
  "reply_survival",
  "conversion_rate",
];
const NAMES = [
  "discovery_volume",
  "high_intent_opportunities",
  "replies_published",
  "replies_live",
  "replies_removed",
  "upvotes",
  "visits_measured",
  "visits_attributed",
  "visits_estimated",
  "leads_measured",
  "leads_attributed",
  "other_leads_measured",
  "other_leads_estimated",
  ...RATES,
];
const VALUES: Record<string, number> = {
  discovery_volume: 1200,
  replies_published: 3,
  visits_measured: 50,
  visits_estimated: 100,
};
const FIGURES = NAMES.map((name) => ({
  name,
  value: VALUES[name] ?? null,
  numerator: null,
  denominator: null,
  reason: name in VALUES ? null : `No basis for ${name}.`,
  note: null,
  never_checked: null,
}));
const PERIOD = { first_day: "2026-12-01", last_day: "2026-12-01" };
const SUMMARY = {
  period: PERIOD,
  definitions: NAMES.map((name) => ({
    name,
    title: `Title of ${name}`,
    kind: RATES.includes(name) ? "rate" : "count",
    label: name.endsWith("estimated") ? "estimated" : "measured",
    basis: "our_records",
    counts: "",
    out_of: null,
    date: "The day it happened.",
    note: null,
  })),
  figures: FIGURES,
};

const item = (changes: object) => ({ id: null, name: null, community: null, detail: null, ...changes });
const SETUP = {
  finished: true,
  steps: [{ step: "profile", done: true, optional: false }],
};
const BUSY = {
  setup: SETUP,
  attention: [
    { kind: "replies_to_post", total: 4, items: [item({ id: "t9", name: "Approved one" })] },
    {
      kind: "replies_to_approve",
      total: 5,
      items: [
        item({ id: "t1", name: "Which inbox?", community: "saas" }),
        item({ id: "t2", community: "startups" }),
      ],
    },
    { kind: "replies_to_check", total: 1, items: [item({ id: "p1", name: "Shared email" })] },
    {
      kind: "scans_failed",
      total: 1,
      items: [item({ name: "fresh", detail: "Google is not answering." })],
    },
    { kind: "discovery_paused", total: 1, items: [] },
    { kind: "rules_to_confirm", total: 1, items: [item({ name: "saas" })] },
    { kind: "from_a_newer_version", total: 1, items: [] },
  ],
  pending_approvals: 5,
  has_threads: true,
  opportunities: {
    items: [
      {
        id: "t3",
        title: "Looking for a help desk",
        community: "smallbusiness",
        posted_at: null,
        first_seen_at: new Date().toISOString(),
        google_position: 4,
        score_total: 91,
        intent_type: "looking_to_buy",
        reason: "They ask what to buy.",
      },
    ],
    total: 8,
  },
  activity: [
    {
      id: "a1",
      created_at: new Date().toISOString(),
      actor_user_id: "1",
      actor_email: "ann@example.com",
      action: "reply_approved",
      details: {},
    },
  ],
  notifications: null,
  failed: [] as string[],
};
const NEW = {
  ...BUSY,
  setup: {
    finished: false,
    steps: [
      { step: "profile", done: true, optional: false },
      { step: "searches", done: false, optional: false },
      { step: "team", done: false, optional: true },
    ],
  },
  attention: [],
  pending_approvals: 0,
  has_threads: false,
  opportunities: { items: [], total: 0 },
  activity: [],
};
const ENGINES = {
  engines: [
    {
      engine: "chatgpt",
      weeks: [
        {
          week: "2026-W52",
          questions: 10,
          answered: 10,
          failed: 0,
          pending: 0,
          brand_mentions: 4,
          mention_rate: 0.4,
          share: null,
          competitors: [],
          change: null,
        },
      ],
    },
  ],
};
const ANSWERS = {
  "GET /overview": () => BUSY as object,
  "GET /analytics": () => SUMMARY as object,
  "GET /analytics/over-time": () => ({ unit: "day", parts: [{ period: PERIOD, figures: FIGURES }] }),
  "GET /visibility/engines": () => ENGINES as object,
};
const OWNER: Permission[] = ["view_work", "view_analytics", "manage_discovery", "manage_settings"];
const page = (path: string) => `/organizations/${ORGANIZATION_ID}${path}`;

afterEach(() => vi.unstubAllGlobals());

function Access() {
  const { can, apiPath } = useOrganization();
  return <p>{`${can("manage_team")} ${can("manage_billing")} ${apiPath("/members")}`}</p>;
}

it("shows the organization in the address, and what its member may do", () => {
  stubBackend(ANSWERS);
  renderInOrganization(
    <>
      <Overview />
      <Access />
    </>,
    ["manage_team"],
  );

  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Overview");
  expect(screen.getByText("Acme")).toBeInTheDocument();
  expect(
    screen.getByText(`true false /organizations/${ORGANIZATION_ID}/members`),
  ).toBeInTheDocument();
});

it("links everything that waits to the place to act", async () => {
  stubBackend(ANSWERS);
  renderInOrganization(<Overview />, OWNER);
  expect(await screen.findByText("5 replies wait for your approval")).toBeInTheDocument();
  for (const [name, path] of [
    ["Which inbox?", "/replies/t1"],
    ["Untitled thread in r/startups", "/replies/t2"],
    ["See all 5: 5 replies wait for your approval", "/replies"],
    ["See all 4: 4 approved replies to post", "/replies?state=approved"],
    ["Shared email", "/published/p1"],
    ["Scan for fresh threads", "/fresh"],
    ["Discovery is paused", "/ranking"],
    ["r/saas", "/policies/saas"],
    ["Looking for a help desk", "/opportunities/t3"],
    ["See these and 7 more", "/opportunities"],
    ["See all activity", "/settings/activity"],
  ]) {
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", page(path));
  }
  expect(screen.getByText("Google is not answering.")).toBeInTheDocument();
  expect(screen.getByText("Approved a reply")).toBeInTheDocument();
  expect(screen.queryByText("Finish your setup")).not.toBeInTheDocument();
});

it("lists an opportunity whose explanation was deleted", async () => {
  const [item] = BUSY.opportunities.items;
  const opportunities = { items: [{ ...item, reason: null }], total: 1 };
  stubBackend({ ...ANSWERS, "GET /overview": () => ({ ...BUSY, opportunities }) });
  renderInOrganization(<Overview />, OWNER);
  expect(await screen.findByRole("link", { name: "Looking for a help desk" })).toBeInTheDocument();
});

it("shows each figure with its label, and says why one is missing", async () => {
  const calls = stubBackend(ANSWERS);
  renderInOrganization(<Overview />, OWNER);
  const tile = async (name: string) => (await screen.findByRole("heading", { name })).closest("li")!;
  expect(await tile("Threads found")).toHaveTextContent("1,200Measured");
  expect(await tile("Visits")).toHaveTextContent("50Measured100Estimated");
  expect(await tile("Upvotes")).toHaveTextContent("No data. No basis for upvotes.");
  expect(await tile("Leads")).toHaveTextContent("No data. No leads are recorded for this period.");
  expect(await tile("Pending approvals")).toHaveTextContent("5MeasuredRight now");
  expect(await tile("AI visibility rate")).toHaveTextContent(
    "ChatGPT40%MeasuredIn 4 of 10 answers, week of 21 Dec 2026.",
  );
  expect(await screen.findByRole("heading", { name: "AI visibility by engine" })).toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Change over time" })).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByRole("slider")).toHaveLength(2));
  await expectNoAccessibilityProblems();
  // One request for each part, and nothing twice.
  expect(calls.map(({ path }) => path).sort()).toEqual([
    "/analytics",
    "/analytics/over-time",
    "/overview",
    "/visibility/engines",
  ]);
});

it("shows the newest rate of each engine, and why there is none", async () => {
  const [{ weeks }] = ENGINES.engines;
  const empty = { ...weeks[0], answered: 0, brand_mentions: 0, mention_rate: null };
  const failed = { ...empty, week: "2026-W53", failed: 10 };
  stubBackend({
    ...ANSWERS,
    "GET /visibility/engines": () => ({
      engines: [
        // Its newest check failed, so the rate is the one before it, with that date.
        { engine: "chatgpt", weeks: [{ ...weeks[0], week: "2026-W51", mention_rate: 0.9 }, weeks[0], failed] },
        { engine: "perplexity", weeks: [{ ...empty, failed: 10 }, failed] },
        { engine: "gemini", weeks: [{ ...weeks[0], mention_rate: 0 }] },
      ],
    }),
  });
  renderInOrganization(<Overview />, OWNER);
  const rate = async (name: string) =>
    within((await screen.findByRole("heading", { name: "AI visibility rate" })).closest("li")!)
      .findByText(name)
      .then((term) => term.parentElement!);
  expect(await rate("ChatGPT")).toHaveTextContent("40%MeasuredIn 4 of 10 answers, week of 21 Dec 2026.");
  expect(await rate("Perplexity")).toHaveTextContent(
    "No data. Perplexity gave no answers in the last 2 checks.",
  );
  expect(await rate("Gemini")).toHaveTextContent(/^Gemini0%Measured.*Answered from memory/);
});

it("starts a new organization with its open steps and without numbers", async () => {
  stubBackend({
    ...ANSWERS,
    "GET /overview": () => NEW,
    "GET /visibility/engines": () => ({ engines: [] }),
  });
  renderInOrganization(<Overview />, OWNER);
  const setup = (await screen.findByRole("heading", { name: "Finish your setup" })).closest("section")!;
  expect(setup).toHaveTextContent("1 of 2 steps done.");
  expect(within(setup).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    page("/settings/lists"),
    page("/team"),
  ]);
  expect(screen.getByText("No threads have been found yet")).toBeInTheDocument();
  expect(screen.queryByText("Key figures")).not.toBeInTheDocument();
  expect(screen.queryByText("Needs your attention")).not.toBeInTheDocument();
  expect(await screen.findByRole("link", { name: "Add questions that buyers ask" })).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("shows an analyst the numbers and their own notifications, but no threads", async () => {
  stubBackend({
    ...ANSWERS,
    "GET /overview": () => ({
      ...BUSY,
      setup: { finished: true, steps: [] },
      attention: [],
      opportunities: null,
      activity: null,
      notifications: [
        { id: "n1", kind: "visibility_report_ready", payload: {}, created_at: "2026-12-28T10:00:00Z" },
      ],
    }),
  });
  renderInOrganization(<Overview />, ["view_analytics"]);
  expect(await screen.findByText("Nothing waits for you right now.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "A new AI visibility report is ready." })).toHaveAttribute(
    "href",
    page("/visibility"),
  );
  expect(screen.queryByText("Best new opportunities")).not.toBeInTheDocument();
});

it("keeps the other parts when one fails, and tries again", async () => {
  const user = userEvent.setup();
  let failed = ["attention", "opportunities"];
  stubBackend({
    ...ANSWERS,
    "GET /analytics": () => refusal(422, "broken", "No figures."),
    "GET /overview": () => ({
      ...BUSY,
      failed,
      opportunities: failed.length ? null : BUSY.opportunities,
    }),
  });
  renderInOrganization(<Overview />, OWNER);
  expect(await screen.findByText("Not everything could be checked")).toBeInTheDocument();
  expect(screen.getByText("Which inbox?")).toBeInTheDocument();
  expect(screen.getByText("The opportunities could not be loaded")).toBeInTheDocument();
  expect(await screen.findByText("The figures could not be loaded")).toBeInTheDocument();
  failed = [];
  await user.click(screen.getAllByRole("button", { name: "Try again" })[0]);
  expect(await screen.findByText("Looking for a help desk")).toBeInTheDocument();
  expect(screen.queryByText("Not everything could be checked")).not.toBeInTheDocument();
});
