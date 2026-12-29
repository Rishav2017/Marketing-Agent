import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { Analytics } from "./analytics";
import { lastDays, problemWith, readPeriod } from "./period";

const RATES = [
  "opportunity_conversion",
  "approval_rate",
  "publishing_rate",
  "reply_survival",
  "conversion_rate",
];
const ESTIMATED = ["reply_survival", "upvotes", "visits_estimated", "other_leads_estimated"];
const NAMES = [
  "discovery_volume",
  "high_intent_opportunities",
  "replies_published",
  "replies_live",
  "replies_removed",
  ...RATES.slice(0, 4),
  "upvotes",
  "visits_measured",
  "visits_attributed",
  "visits_estimated",
  "leads_measured",
  "leads_attributed",
  "conversion_rate",
  "other_leads_measured",
  "other_leads_estimated",
];
const DEFINITIONS = NAMES.map((name) => ({
  name,
  title: `Title of ${name}`,
  kind: RATES.includes(name) ? "rate" : "count",
  label: ESTIMATED.includes(name)
    ? "estimated"
    : name.endsWith("attributed")
      ? "attributed"
      : "measured",
  basis: name === "reply_survival" ? "told_by_people" : "our_records",
  counts: `What ${name} counts.`,
  out_of: RATES.includes(name) ? "The whole." : null,
  date: "The day it happened.",
  note: null,
}));

function figures(values: Record<string, object> = {}) {
  return NAMES.map((name) => ({
    name,
    value: null,
    numerator: RATES.includes(name) ? 0 : null,
    denominator: RATES.includes(name) ? 0 : null,
    reason: `No basis for ${name}.`,
    note: null,
    never_checked: null,
    ...values[name],
  }));
}
const FULL = figures({
  discovery_volume: { value: 1200, reason: null },
  reply_survival: {
    value: 0.5,
    numerator: 2,
    denominator: 4,
    reason: null,
    never_checked: 3,
    note: "3 of 7 replies were never checked.",
  },
});
const SUMMARY = {
  period: { first_day: "2026-12-01", last_day: "2026-12-03" },
  definitions: DEFINITIONS,
  figures: FULL,
};
const OVER_TIME = {
  unit: "day",
  parts: ["2026-12-01", "2026-12-02"].map((day, index) => ({
    period: { first_day: day, last_day: day },
    figures: index ? FULL : figures(),
  })),
};
const GROUPS = {
  items: [
    { key: "saas", name: "saas", figures: FULL },
    { key: null, name: "Subreddit not known", figures: figures() },
  ],
  total: 30,
  page: 1,
  page_size: 25,
};
const ANSWERS = {
  "GET /analytics": () => SUMMARY,
  "GET /analytics/over-time": () => OVER_TIME,
  "GET /analytics/breakdown": () => GROUPS,
};

function show(permissions: Permission[] = ["view_analytics", "export_analytics"], address = "") {
  return renderInOrganization(
    <SearchParamsContext.Provider value={new URLSearchParams(address)}>
      <Analytics />
    </SearchParamsContext.Provider>,
    permissions,
  );
}

afterEach(() => vi.unstubAllGlobals());

it("shows each figure with its label, counts and meaning, and no made-up zero", async () => {
  const calls = stubBackend(ANSWERS);
  show(undefined, "from=2026-12-01&to=2026-12-03");
  const survival = (await screen.findByRole("heading", { name: "Title of reply_survival" })).closest("li")!;
  expect(survival).toHaveTextContent(/Estimated50%2 of 43 of 7 replies were never checked/);
  expect(survival).toHaveTextContent("We did not measure them ourselves");
  expect(survival).toHaveTextContent("What reply_survival counts.");
  const visits = screen.getByRole("heading", { name: "Title of visits_measured" }).closest("li")!;
  expect(visits).toHaveTextContent("No data. No basis for visits_measured.");

  expect(await screen.findByRole("slider")).toHaveAttribute(
    "aria-valuetext",
    "Dec 2, 2026; Title of discovery_volume (measured) 1,200",
  );
  expect(calls[0].query).toEqual({ first_day: "2026-12-01", last_day: "2026-12-03" });
  expect(screen.getByRole("link", { name: "Download CSV" })).toHaveAttribute(
    "href",
    expect.stringMatching(/analytics\/export\?first_day=2026-12-01&last_day=2026-12-03$/),
  );
  await screen.findByRole("row", { name: /r\/saas/ });
  await expectNoAccessibilityProblems();
});

it("sorts, splits and pages the breakdown on the server", async () => {
  const user = userEvent.setup();
  const calls = stubBackend(ANSWERS);
  show();
  const last = () => calls.filter(({ path }) => path === "/analytics/breakdown").at(-1)!.query;
  const row = await screen.findByRole("row", { name: /r\/saas/ });
  expect(row).toHaveTextContent("50%2 of 43 never checked");
  // Not only in a tooltip, which neither keyboards nor touch can open.
  expect(row).toHaveTextContent("No dataNo basis for approval_rate.");
  expect(last()).toMatchObject({ by: "community", sort: "discovery_volume", descending: "true", page: "1" });

  await user.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(last().page).toBe("2"));
  const table = screen.getByRole("table", { name: "Figures by subreddit" });
  await user.click(within(table).getByRole("button", { name: "Title of reply_survival" }));
  await waitFor(() => expect(last()).toMatchObject({ sort: "reply_survival", page: "1" }));
  expect(within(table).getByRole("columnheader", { name: "Title of reply_survival" })).toHaveAttribute(
    "aria-sort",
    "descending",
  );
  await user.click(within(table).getByRole("button", { name: "Subreddit" }));
  await waitFor(() => expect(last().sort).toBeUndefined());

  await user.click(screen.getByRole("combobox", { name: "Split by" }));
  await user.click(await screen.findByRole("option", { name: "Publisher" }));
  await waitFor(() => expect(last()).toMatchObject({ by: "publisher", sort: "approval_rate" }));
  const publishers = screen.getByRole("table", { name: "Figures by publisher" });
  expect(within(publishers).queryByText("Title of discovery_volume")).not.toBeInTheDocument();
});

it("says that nothing happened, and hides the export from those who may not", async () => {
  stubBackend({ ...ANSWERS, "GET /analytics": () => ({ ...SUMMARY, figures: figures() }) });
  show(["view_analytics"]);
  expect(await screen.findByText("Nothing happened in this period")).toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("recovers from an error", async () => {
  let fails = true;
  stubBackend({
    ...ANSWERS,
    "GET /analytics": () => (fails ? refusal(422, "invalid_period", "Choose at most 366 days.") : SUMMARY),
  });
  show();
  expect(await screen.findByText("The figures could not be loaded")).toBeInTheDocument();
  fails = false;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Published replies" })).toBeInTheDocument();
});

it("asks for nothing without the permission", () => {
  const calls = stubBackend({});
  show(["view_work"]);
  expect(screen.getByText("You cannot see analytics")).toBeInTheDocument();
  expect(calls).toEqual([]);
});

it("checks the days that a person chooses", async () => {
  const user = userEvent.setup();
  stubBackend(ANSWERS);
  show(undefined, "from=2026-12-01&to=2026-12-03");
  await user.clear(screen.getByLabelText("First day"));
  await user.type(screen.getByLabelText("First day"), "2026-12-09");
  await user.click(screen.getByRole("button", { name: "Show these days" }));
  expect(await screen.findByText("The first day must not be after the last day.")).toBeInTheDocument();
});

it("reads periods from the address", () => {
  const now = Date.parse("2026-12-29T23:00:00Z");
  expect(lastDays(7, now)).toEqual({ firstDay: "2026-12-23", lastDay: "2026-12-29" });
  expect(problemWith({ firstDay: "2025-12-28", lastDay: "2026-12-29" }, now)).toMatch("at most 366");
  expect(problemWith({ firstDay: "2025-12-29", lastDay: "2026-12-29" }, now)).toBeNull();
  expect(problemWith({ firstDay: "2026-12-01", lastDay: "2026-12-30" }, now)).toMatch("future");
  expect(readPeriod(new URLSearchParams("from=junk&to=2026-12-01&days=90")).preset).toBe("90");
  expect(readPeriod(new URLSearchParams("days=5")).preset).toBe("30");
});
