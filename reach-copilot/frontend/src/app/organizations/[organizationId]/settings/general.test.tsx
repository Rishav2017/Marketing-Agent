import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { expect, it } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { General } from "./general";
import { SettingsFrame } from "./settings-frame";

function open(permissions: Permission[]) {
  renderInOrganization(
    <PathnameContext.Provider value={`/organizations/${ORGANIZATION_ID}/settings`}>
      <SettingsFrame>
        <General />
      </SettingsFrame>
    </PathnameContext.Provider>,
    permissions,
  );
}

const sections = () => screen.getAllByRole("link").map((link) => link.textContent);

it("shows each person only the sections they may open", async () => {
  open(["view_organization", "view_work", "publish_replies"]);
  expect(sections()).toEqual(["General", "Product profile", "Search lists", "Searches", "Posting identities"]);
  expect(screen.getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("renames the organization", async () => {
  const user = userEvent.setup();
  let refuse = true;
  const calls = stubBackend({
    "PATCH ": ({ body }) =>
      refuse
        ? refusal(422, "validation_error", "Not valid.", [{ field: "name", message: "Too odd" }])
        : body,
  });
  open(["view_organization", "manage_settings"]);
  expect(sections()).toEqual(["General", "Activity"]);

  const name = screen.getByRole("textbox", { name: "Name" });
  await user.clear(name);
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(name).toHaveAccessibleDescription(/Enter the name/);
  expect(calls).toHaveLength(0);

  await user.type(name, " Better ");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Too odd.")).toBeInTheDocument();

  refuse = false;
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Name saved")).toBeInTheDocument();
  expect(calls.at(-1)?.body).toEqual({ name: "Better" });
});
