import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { Searches } from "./searches";

const defaults = {
  buyer_intent: 30,
  product_relevance: 25,
  problem_alignment: 20,
  search_visibility: 10,
  audience_fit: 10,
  recency: 5,
};
const weights = () => ({ weights: { ...defaults, recency: 8 }, version: 1, defaults });
const others = {
  "GET /discovery": () => discovery,
  "GET /search-queries": () => ({ items: [], total: 0 }),
};
const scan = { can_search: true, last_scan_at: null, running: null, last_run: null };
const discovery = {
  paused: false,
  searches: 1,
  subreddit_searches: [] as { subreddit: string; query: string }[],
  ranking: scan,
  fresh: scan,
  budget: { monthly: 2000, left: 1540, kept_for_ranking: 4, resets_at: "2027-01-01T00:00:00Z" },
};

it("shows the searches left and switches a search off", async () => {
  const user = userEvent.setup();
  let active = true;
  const query = () => ({ id: "1", text: "best crm reddit", origin: "generated", active });
  stubBackend({
    ...others,
    "GET /scoring-weights": weights,
    "GET /search-queries": () => ({ items: [query()], total: 1 }),
    "PATCH /search-queries/1": ({ body }) => {
      ({ active } = body as { active: boolean });
      return query();
    },
  });
  renderInOrganization(<Searches />, ["view_work", "manage_discovery"]);

  expect(await screen.findByText(/^1,540 of 2,000 left until .*2027/)).toBeInTheDocument();
  expect(screen.getByText(/leave 4 of them for this month/)).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Actions for best crm reddit" }));
  await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
  expect(screen.getByText("None. They need an active subreddit and an active keyword.")).toBeInTheDocument();
  expect(await within(screen.getByRole("listitem")).findByText("Paused")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("tells an analyst that this is not for their role", () => {
  stubBackend({});
  renderInOrganization(<Searches />, ["view_analytics"]);
  expect(screen.getByText("Your role does not include this")).toBeInTheDocument();
});

it("shows the weekly searches inside subreddits", async () => {
  const query = 'site:reddit.com/r/saas (crm OR "sales tool")';
  stubBackend({
    ...others,
    "GET /scoring-weights": weights,
    "GET /discovery": () => ({ ...discovery, subreddit_searches: [{ subreddit: "saas", query }] }),
  });
  renderInOrganization(<Searches />, ["view_work"]);
  const list = await screen.findByRole("list", { name: "Searches inside your subreddits" });
  expect(within(list).getByText("r/saas")).toBeInTheDocument();
  expect(within(list).getByText(query)).toBeInTheDocument();
  expect(screen.getByText("1 search a week")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

afterEach(() => vi.unstubAllGlobals());

const weight = (name: string) => screen.getByRole("textbox", { name });

it("changes the scoring weights, checks them first and says when the scores follow", async () => {
  vi.stubGlobal(
    "EventSource",
    class {
      static CLOSED = 2;
      addEventListener() {}
      close() {}
    },
  );
  const user = userEvent.setup();
  const calls = stubBackend({
    ...others,
    "GET /scoring-weights": weights,
    "PUT /scoring-weights": ({ body }) => {
      const { version, ...sent } = body as typeof defaults & { version: number };
      return { weights: sent, version: version + 1, defaults, job_run_id: "j1" };
    },
    "GET /job-runs/j1": () => ({
      id: "j1",
      kind: "recalculate_scores",
      status: "succeeded",
      step: null,
      done: null,
      total: null,
      error: null,
      started_by: null,
      result_id: null,
      created_at: "2026-12-29T10:00:00Z",
      started_at: null,
      finished_at: null,
    }),
  });
  renderInOrganization(<Searches />, ["view_work", "manage_settings"]);
  const sent = () => calls.filter(({ method }) => method === "PUT").map(({ body }) => body);

  expect(await screen.findByRole("textbox", { name: "Recency" })).toHaveValue("8");
  expect(weight("Recency")).toHaveAccessibleDescription(/Default: 5\./);
  const save = screen.getByRole("button", { name: "Save weights" });
  expect(save).toBeDisabled();
  await expectNoAccessibilityProblems();

  await user.clear(weight("Recency"));
  await user.type(weight("Recency"), "101");
  await user.click(save);
  expect(await screen.findByText("Enter a whole number from 0 to 100.")).toBeInTheDocument();
  for (const name of screen.getAllByRole("textbox")) {
    await user.clear(name);
    await user.type(name, "0");
  }
  await user.click(save);
  expect(await screen.findByText("At least one part must count more than 0.")).toBeInTheDocument();
  expect(sent()).toEqual([]);

  await user.click(screen.getByRole("button", { name: "Fill in the defaults" }));
  await user.click(save);
  expect(await screen.findByText("Every score uses these weights now.")).toBeInTheDocument();
  expect(sent()).toEqual([{ ...defaults, version: 1 }]);
  expect(save).toBeDisabled();
});

it("does not overwrite weights that someone else changed", async () => {
  const user = userEvent.setup();
  let saved = weights();
  stubBackend({
    ...others,
    "GET /scoring-weights": () => saved,
    "PUT /scoring-weights": () => refusal(409, "weights_changed", "Someone else changed the weights."),
  });
  renderInOrganization(<Searches />, ["view_work", "manage_settings"]);

  await user.type(await screen.findByRole("textbox", { name: "Recency" }), "0");
  saved = { ...weights(), version: 2, weights: { ...defaults, recency: 44 } };
  await user.click(screen.getByRole("button", { name: "Save weights" }));
  expect(await screen.findByText("Someone else changed the weights.")).toBeInTheDocument();
  expect(weight("Recency")).toHaveValue("80");

  await user.click(screen.getByRole("button", { name: "Drop my changes and load the latest" }));
  await waitFor(() => expect(weight("Recency")).toHaveValue("44"));
  expect(screen.queryByText("Someone else changed the weights.")).not.toBeInTheDocument();
});

it("shows the weights to those who may not change them", async () => {
  stubBackend({ ...others, "GET /scoring-weights": weights });
  renderInOrganization(<Searches />, ["view_work", "manage_discovery"]);
  expect(await screen.findByText("Only an owner or admin can change this.")).toBeInTheDocument();
  expect(screen.getByText("Recency").nextSibling).toHaveTextContent("8");
  expect(screen.queryByRole("button", { name: "Save weights" })).not.toBeInTheDocument();
});
