import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { DiscoveryControls } from "./discovery-controls";

const researcher: Permission[] = ["view_work", "manage_discovery"];

/** Never connects, so runs are followed by asking. */
class SilentEventSource extends EventTarget {
  static readonly CLOSED = 2;
  readyState = 0;
  close() {}
}

beforeEach(() => vi.stubGlobal("EventSource", SilentEventSource));
afterEach(() => vi.unstubAllGlobals());

function aRun(changes = {}) {
  return {
    id: "run-1",
    kind: "scan_rankings",
    status: "running",
    step: "searching_google",
    done: 3,
    total: 12,
    error: null,
    started_by: null,
    result_id: null,
    created_at: "2026-12-28T10:00:00Z",
    started_at: null,
    finished_at: null,
    ...changes,
  };
}

const never: {
  can_search: boolean;
  last_scan_at: string | null;
  running: unknown;
  last_run: unknown;
} = { can_search: true, last_scan_at: null, running: null, last_run: null };

function aState(changes = {}) {
  return {
    paused: false,
    searches: 12,
    subreddit_searches: [],
    ranking: never,
    fresh: never,
    budget: {
      monthly: 2000,
      left: 1900,
      kept_for_ranking: 12,
      resets_at: "2027-01-01T00:00:00Z",
    },
    ...changes,
  };
}

it("starts a scan, follows it and then loads the state again", async () => {
  const user = userEvent.setup();
  let run = aRun();
  let last = never;
  const calls = stubBackend({
    "GET /discovery": () => aState({ ranking: last }),
    "POST /discovery/scans/ranking": () => aRun({ status: "queued", done: null, total: null }),
    "GET /job-runs/run-1": () => run,
  });
  renderInOrganization(<DiscoveryControls kind="ranking" />, researcher);
  expect(await screen.findByText("No scan has finished yet.")).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await user.click(screen.getByRole("button", { name: "Scan now" }));
  expect(await screen.findByText("Searched 3 of 12")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  expect(screen.getByRole("button", { name: "Scan now" })).toBeDisabled();
  await expectNoAccessibilityProblems();

  run = aRun({
    status: "succeeded",
    done: 12,
    finished_at: "2026-12-28T10:01:00Z",
  });
  last = { ...never, last_scan_at: "2026-12-28T10:01:00Z" };
  expect(await screen.findByText(/^Last scan: /, {}, { timeout: 8000 })).toBeInTheDocument();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled());
  expect(calls.filter(({ path }) => path === "/discovery").length).toBeGreaterThan(1);
}, 15_000);

it("pauses and resumes", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /discovery": () => aState(),
    "PATCH /discovery": ({ body }) => aState(body as object),
  });
  renderInOrganization(<DiscoveryControls kind="fresh" />, researcher);

  await user.click(await screen.findByRole("button", { name: "Pause discovery" }));
  expect(await screen.findByText(/no scan starts until it is resumed/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Scan now" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Resume discovery" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Scan now" })).toBeEnabled());
  expect(calls.filter(({ method }) => method === "PATCH").map(({ body }) => body)).toEqual([
    { paused: true },
    { paused: false },
  ]);
});

it("says why a scan did not start and shows the real state", async () => {
  const user = userEvent.setup();
  let paused = false;
  stubBackend({
    "GET /discovery": () => aState({ paused }),
    "POST /discovery/scans/fresh": () => {
      paused = true;
      return refusal(409, "discovery_paused", "Discovery is paused. Resume it to scan.");
    },
  });
  renderInOrganization(<DiscoveryControls kind="fresh" />, researcher);

  await user.click(await screen.findByRole("button", { name: "Scan now" }));
  expect(await screen.findAllByText("The scan did not start")).not.toHaveLength(0);
  expect(screen.getAllByText("Discovery is paused. Resume it to scan.")).not.toHaveLength(0);
  expect(await screen.findByRole("button", { name: "Resume discovery" })).toBeInTheDocument();
});

it("shows a viewer the state and the last problem, without buttons", async () => {
  const error = {
    code: "search_unavailable",
    message: "Google search is not answering.",
  };
  stubBackend({
    "GET /discovery": () =>
      aState({
        searches: 0,
        ranking: { ...never, last_run: aRun({ status: "failed", error }) },
      }),
  });
  renderInOrganization(<DiscoveryControls kind="ranking" />, ["view_work"]);

  expect(
    await screen.findByText(/stopped early. Google search is not answering/),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "See the searches" })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/settings\/searches$/),
  );
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("can load the state again after a failure", async () => {
  const user = userEvent.setup();
  let broken = true;
  stubBackend({
    "GET /discovery": () => (broken ? refusal(400, "bad", "It did not work") : aState()),
  });
  renderInOrganization(<DiscoveryControls kind="fresh" />, researcher);

  await screen.findByText("The state of the scan could not be loaded");
  broken = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Scan now" })).toBeEnabled();
});

it("can start a fresh scan for searches inside subreddits alone", async () => {
  const state = aState({
    searches: 0,
    subreddit_searches: [{ subreddit: "saas", query: "q" }],
  });
  stubBackend({ "GET /discovery": () => state });
  renderInOrganization(<DiscoveryControls kind="fresh" />, researcher);
  expect(await screen.findByRole("button", { name: "Scan now" })).toBeEnabled();
  expect(screen.queryByText(/nothing to search for/)).not.toBeInTheDocument();
});

it("says what is missing when nothing can do the searches", async () => {
  stubBackend({
    "GET /discovery": () =>
      aState({
        ranking: { ...never, can_search: false },
        fresh: { ...never, can_search: false },
      }),
  });
  const { unmount } = renderInOrganization(<DiscoveryControls kind="fresh" />, [
    ...researcher,
    "manage_integrations",
  ]);
  expect(await screen.findByRole("link", { name: "Connect a research tool" })).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/integrations`,
  );
  expect(screen.getByRole("button", { name: "Scan now" })).toBeDisabled();
  unmount();

  renderInOrganization(<DiscoveryControls kind="ranking" />, researcher);
  expect(await screen.findByText(/Rankings need Google search/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Scan now" })).toBeDisabled();
});
