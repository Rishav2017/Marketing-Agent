import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { Activity } from "./activity";
import { describeEntry } from "./describe-entry";

function entry(id: string, action: string, details: Record<string, unknown>) {
  return {
    id,
    created_at: "2026-12-28T10:00:00Z",
    actor_user_id: "1",
    actor_email: "ann@example.com",
    action,
    details,
  };
}

it("shows entries in words, and older ones on request", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /audit-log": ({ query }) =>
      query.cursor
        ? { entries: [entry("2", "organization_created", { name: "Acme" })], next_cursor: null }
        : {
            entries: [entry("1", "organization_renamed", { old_name: "Acme", new_name: "Best" })],
            next_cursor: "1",
          },
  });
  renderInOrganization(<Activity />, ["manage_settings"]);

  expect(
    await screen.findByText("Renamed the organization from Acme to Best"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show older" }));
  expect(await screen.findByText("Created the organization Acme")).toBeInTheDocument();
  expect(calls.at(-1)?.query.cursor).toBe("1");
  expect(screen.queryByRole("button", { name: "Show older" })).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await user.click(screen.getByRole("combobox", { name: "Show" }));
  await user.click(await screen.findByRole("option", { name: "Roles changed" }));
  expect(calls.at(-1)?.query).toEqual({ action: "member_roles_changed", limit: "25" });
});

it.each([
  ["member_removed", { email: "bo@example.com", roles: ["reviewer", "publisher"] }, "Removed bo@example.com, who was reviewer, publisher"],
  ["poster_changed", { user_id: "1", fields: ["job_title"] }, "Changed their own posting identity: job title"],
  ["poster_added", { user_id: "2" }, "Added another person’s posting identity"],
  ["policy_confirmed", { subreddit: "saas", version: 2, outcome: "help_only", loosened: ["links"] }, "Confirmed version 2 of the rules for r/saas. It allows more than was recommended for: links"],
  ["thread_assigned", { user_id: "1" }, "Assigned a thread to themselves"],
  ["thread_assigned", { user_id: "2" }, "Assigned a thread to another person"],
  ["thread_assigned", { user_id: null }, "Left a thread without anyone assigned to it"],
  ["scan_started", { kind: "fresh" }, "Started a fresh scan"],
  ["discovery_list_changed", { list: "search-queries", change: "switched_off", count: 1 }, "Switched off 1 search query"],
  ["from_a_newer_version", {}, "From a newer version"],
])("describes %s", (action, details, words) => {
  expect(describeEntry(entry("1", action, details))).toBe(words);
});

it("is closed to people who may not change settings", () => {
  renderInOrganization(<Activity />, ["view_work"]);
  expect(screen.getByText("Your role does not include this")).toBeInTheDocument();
});
