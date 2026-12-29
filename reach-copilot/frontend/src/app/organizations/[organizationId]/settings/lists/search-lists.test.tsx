import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { expect, it } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { SearchLists } from "./search-lists";

const researcher: Permission[] = ["view_work", "manage_discovery"];

function item(id: string, text: string, changes = {}) {
  return { id, text, origin: "user", active: true, ...changes };
}

function open(list: string, permissions: Permission[]) {
  renderInOrganization(
    <SearchParamsContext.Provider value={new URLSearchParams({ list })}>
      <SearchLists />
    </SearchParamsContext.Provider>,
    permissions,
  );
}

it("only shows the list to someone who may not change it", async () => {
  stubBackend({
    "GET /subreddits": () => ({
      items: [item("1", "freelance", { origin: "ai_suggestion", active: false })],
      total: 1,
    }),
  });
  open("subreddits", ["view_work", "manage_settings"]);

  const row = await screen.findByRole("listitem");
  expect(row).toHaveTextContent("r/freelanceAI suggestionPaused");
  expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Add/ })).not.toBeInTheDocument();
  expect(screen.getByText("Only an owner or researcher can change this list.")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("adds several at once and names the refused line", async () => {
  const user = userEvent.setup();
  let refuse = true;
  const calls = stubBackend({
    "GET /keywords": () => ({ items: [], total: 0 }),
    "POST /keywords": () =>
      refuse
        ? refusal(422, "validation_error", "Not valid.", [
            { field: "items.1", message: "Use at least one letter or number." },
          ])
        : { added: [item("1", "crm")], already_present: 1 },
  });
  open("keywords", researcher);
  expect(await screen.findByText("No keywords yet")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Add keywords" }));
  await user.type(screen.getByRole("textbox", { name: "Keywords" }), "crm\n\n!!");
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("Line 2: Use at least one letter or number.")).toBeInTheDocument();
  await expectNoAccessibilityProblems(screen.getByRole("dialog"));

  refuse = false;
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("Added 1 keyword")).toBeInTheDocument();
  expect(calls.find(({ method }) => method === "POST")?.body).toEqual({ items: ["crm", "!!"] });
  expect(screen.queryByRole("textbox", { name: "Keywords" })).not.toBeInTheDocument();
});

it("searches, pages, pauses and removes", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /competitors": ({ query }) =>
      query.page === "2"
        ? { items: [item("2", "Zeta")], total: 26 }
        : { items: [item("1", "Alpha")], total: query.search ? 1 : 26 },
    "PATCH /competitors/1": () => item("1", "Alpha", { active: false }),
    "DELETE /competitors/2": () => new Response(null, { status: 204 }),
  });
  const lastList = () => calls.filter(({ method }) => method === "GET").at(-1)?.query;
  open("competitors", researcher);

  await user.click(await screen.findByRole("button", { name: "Actions for Alpha" }));
  await user.click(await screen.findByRole("menuitem", { name: "Pause" }));
  expect(await screen.findByText("Paused “Alpha”")).toBeInTheDocument();
  expect(calls.find(({ method }) => method === "PATCH")?.body).toEqual({ active: false });

  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(await screen.findByRole("button", { name: "Actions for Zeta" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
  expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  // The last one on its page is gone, so the page before it is shown.
  expect(await screen.findByText("Page 1 of 2, 26 in all")).toBeInTheDocument();
  expect(calls.some(({ method }) => method === "DELETE")).toBe(true);

  await user.type(screen.getByRole("searchbox", { name: "Search" }), "al");
  await waitFor(() => expect(lastList()).toMatchObject({ search: "al", page: "1" }));
}, 20_000);
