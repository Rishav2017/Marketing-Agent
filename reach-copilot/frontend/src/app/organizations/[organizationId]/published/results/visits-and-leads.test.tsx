import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { VisitsAndLeads } from "./visits-and-leads";

const EMPTY = { totals: [], campaign: null, items: [], total: 0, page: 1, page_size: 25 };
const LINE = {
  metric: "leads",
  happened_on: "2026-12-20",
  amount: 1,
  evidence: "own_records",
  label: "measured",
  published_reply_id: null,
  thread_title: null,
};
const PREVIEW = {
  preview: "abc",
  to_add: Array.from({ length: 11 }, (_, index) => ({ ...LINE, line: index + 2 })),
  already_recorded: 1,
  problems: [{ line: 14, message: "The type must be visits or leads." }],
  ignored_columns: ["email"],
};

afterEach(() => vi.unstubAllGlobals());

it("shows what a file would add, then adds exactly that", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /results": () => EMPTY,
    "POST /results/import/preview": () => PREVIEW,
    "POST /results/import": () => ({ added: 11, already_recorded: 1, left_out: 1 }),
  });
  renderInOrganization(<VisitsAndLeads />, ["view_analytics", "publish_replies"]);
  await user.click(screen.getByRole("button", { name: "Check the file" }));
  expect(await screen.findByText("Choose a file.")).toBeInTheDocument();

  await user.upload(screen.getByLabelText("CSV file"), new File(["date,type"], "a.csv"));
  await user.click(screen.getByRole("button", { name: "Check the file" }));
  expect(await screen.findByRole("heading", { name: "11 lines to add" })).toBeInTheDocument();
  expect(screen.getByText("Columns not read: email.")).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Lines with a problem" })).toHaveTextContent(
    "14The type must be visits or leads.",
  );
  const table = screen.getByRole("table", { name: "Lines to add" });
  expect(within(table).getAllByRole("row")).toHaveLength(11);
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  await expectNoAccessibilityProblems();

  await user.click(screen.getByRole("button", { name: "Add 11 lines" }));
  expect(await screen.findByText(/Added 11 lines/)).toHaveTextContent("Left out 1 line with a problem.");
  const [checked, added] = calls.filter(({ method }) => method === "POST");
  expect(added.query).toEqual({ preview: "abc" });
  expect(added.body).toBe(checked.body);
});

it("says what is wrong with a file", async () => {
  const user = userEvent.setup();
  stubBackend({
    "GET /results": () => EMPTY,
    "POST /results/import/preview": () => refusal(422, "unreadable_file", "This file is empty."),
  });
  renderInOrganization(<VisitsAndLeads />, ["view_analytics", "publish_replies"]);
  await user.upload(screen.getByLabelText("CSV file"), new File([""], "a.csv"));
  await user.click(screen.getByRole("button", { name: "Check the file" }));
  expect(await screen.findByText("This file is empty.")).toBeInTheDocument();
});

it("offers no import to those who only read", async () => {
  stubBackend({ "GET /results": () => EMPTY });
  renderInOrganization(<VisitsAndLeads />, ["view_analytics"]);
  expect(await screen.findByText("No such leads yet")).toBeInTheDocument();
  expect(screen.queryByText("Import a CSV file")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add leads" })).not.toBeInTheDocument();
});
