import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { Team } from "./team";

const ann = member("1", "ann@example.com", ["owner"]);
const bob = member("2", "bob@example.com", ["reviewer", "publisher"]);
const invitation = {
  id: "i1",
  email: "eve@example.com",
  roles: ["analyst"],
  created_at: "2020-01-01T10:00:00Z",
  expires_at: "2020-01-08T10:00:00Z",
};

let calls: ReturnType<typeof stubBackend>;
let refused: Response | null;

function member(user: string, name: string, roles: string[]) {
  return { id: `m${user}`, user_id: user, name, roles, joined_at: "2026-12-01T10:00:00Z" };
}

beforeEach(() => {
  refused = null;
  const orRefusal = (answer: unknown) => () => refused ?? answer;
  calls = stubBackend({
    "GET /members": () => ({ items: [ann, bob], total: 2 }),
    "GET /invitations": () => ({ items: [invitation], total: 1 }),
    "POST /invitations": orRefusal(invitation),
    "POST /invitations/i1/resend": orRefusal(invitation),
    "PATCH /members/m1": orRefusal(ann),
    "DELETE /members/m2": () => new Response(null, { status: 204 }),
  });
});

function changes() {
  return calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, path, body }) => [method, path, body]);
}

it("shows a read-only list to people who may not change the team", async () => {
  renderInOrganization(<Team />, ["view_organization"]);
  expect(await screen.findByText("bob@example.com")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Invite|Change|Remove/ })).not.toBeInTheDocument();
  expect(screen.queryByText("Open invitations")).not.toBeInTheDocument();
  expect(calls.map(({ path }) => path)).toEqual(["/members"]);
  expect(screen.getByRole("button", { name: "Leave" })).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("invites someone with several roles, after asking for what is missing", async () => {
  const user = userEvent.setup();
  renderInOrganization(<Team />, ["manage_team"]);
  await user.click(screen.getByRole("button", { name: "Invite someone" }));
  const dialog = within(await screen.findByRole("dialog"));
  await user.type(dialog.getByLabelText("Email"), "new@example.com");
  await user.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(await dialog.findByText("Choose at least one role.")).toBeInTheDocument();
  expect(changes()).toEqual([]);
  await expectNoAccessibilityProblems();

  await user.click(dialog.getByRole("checkbox", { name: "Reviewer" }));
  await user.click(dialog.getByRole("checkbox", { name: "Publisher" }));
  await user.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(await screen.findByText("Invitation sent")).toBeInTheDocument();
  // The message about it is a dialog too.
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Invite someone" })).not.toBeInTheDocument(),
  );
  expect(changes()).toEqual([
    ["POST", "/invitations", { email: "new@example.com", roles: ["reviewer", "publisher"] }],
  ]);
}, 15_000);

it("keeps the dialog open and says why a change was refused", async () => {
  const user = userEvent.setup();
  refused = refusal(409, "last_owner", "Make someone else an owner first");
  renderInOrganization(<Team />, ["manage_team"]);
  await user.click(await screen.findByRole("button", { name: "Change roles of ann@example.com" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("checkbox", { name: "Owner" })).toBeChecked();
  await user.click(dialog.getByRole("checkbox", { name: "Owner" }));
  await user.click(dialog.getByRole("checkbox", { name: "Admin" }));
  await user.click(dialog.getByRole("button", { name: "Save roles" }));
  expect(await dialog.findByText("Make someone else an owner first.")).toBeInTheDocument();
});

it("removes someone only after a confirmation", async () => {
  const user = userEvent.setup();
  renderInOrganization(<Team />, ["manage_team"]);
  await user.click(await screen.findByRole("button", { name: "Remove bob@example.com" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(changes()).toEqual([]);
  await user.click(dialog.getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("Removed from the team")).toBeInTheDocument();
  expect(changes()).toEqual([["DELETE", "/members/m2", undefined]]);
});

it("sends an expired invitation again, and explains a limit", async () => {
  const user = userEvent.setup();
  renderInOrganization(<Team />, ["manage_team"]);
  expect(await screen.findByText("Expired")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Send again to eve@example.com" }));
  expect(await screen.findByText("Invitation sent again")).toBeInTheDocument();
  expect(changes()).toEqual([["POST", "/invitations/i1/resend", undefined]]);

  refused = refusal(429, "too_many_requests", "Slow down");
  await user.click(screen.getByRole("button", { name: "Send again to eve@example.com" }));
  // Shown once, and once more for screen readers.
  expect(await screen.findAllByText(/Too many attempts/)).not.toHaveLength(0);
});

it("lets only owners touch owners", async () => {
  renderInOrganization(<Team />, ["manage_team"], ["admin"]);
  const user = userEvent.setup();
  expect(await screen.findByRole("button", { name: "Remove bob@example.com" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Change roles of ann@example.com" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Invite someone" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByRole("checkbox", { name: "Owner" })).not.toBeInTheDocument();
});
