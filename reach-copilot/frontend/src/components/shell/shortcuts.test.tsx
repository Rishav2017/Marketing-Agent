import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { ProfileMenu } from "./profile-menu";
import { setShortcutsOn } from "./shortcuts";

const OPPORTUNITIES = `/organizations/${ORGANIZATION_ID}/opportunities`;
let followed: string[];

beforeEach(() => {
  localStorage.clear();
  setShortcutsOn(true);
  followed = [];
});

function show(permissions: Permission[] = ["view_work"]) {
  renderInOrganization(
    <>
      <ProfileMenu />
      <a
        href={OPPORTUNITIES}
        onClick={(event) => {
          event.preventDefault();
          followed.push("opportunities");
        }}
      >
        Opportunities
      </a>
      <main id="content">
        <input type="search" aria-label="Search" />
      </main>
    </>,
    permissions,
  );
}

const help = () => screen.queryByRole("dialog", { name: "Keyboard shortcuts" });

it("opens pages, finds the search and lists the shortcuts", async () => {
  show();
  await userEvent.keyboard("go");
  expect(followed).toEqual(["opportunities"]);
  await userEvent.keyboard("/");
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(screen.getByRole("searchbox")).toHaveValue("");
  await userEvent.click(document.body);
  await userEvent.keyboard("?");
  expect(help()).toBeVisible();
  expect(within(help()!).getByText("Open Opportunities")).toBeVisible();
  await expectNoAccessibilityProblems();
});

it("lists only pages the person may open", async () => {
  show(["view_analytics"]);
  await userEvent.keyboard("?");
  expect(within(help()!).queryByText("Open Opportunities")).not.toBeInTheDocument();
  expect(within(help()!).getByText("Open Overview")).toBeVisible();
});

it("does nothing while someone types, with other keys held, or in the help dialog", async () => {
  show();
  await userEvent.type(screen.getByRole("searchbox"), "go?/");
  expect(screen.getByRole("searchbox")).toHaveValue("go?/");
  await userEvent.click(document.body);
  await userEvent.keyboard("{Control>}g{/Control}o{Meta>}/{/Meta}");
  await userEvent.keyboard("?");
  await userEvent.keyboard("go");
  expect(followed).toEqual([]);
});

it("can be turned off, and on again from the profile menu", async () => {
  show();
  await userEvent.keyboard("?");
  await userEvent.click(screen.getByRole("checkbox", { name: "Use keyboard shortcuts" }));
  await userEvent.keyboard("{Escape}");
  expect(help()).not.toBeInTheDocument();
  await userEvent.keyboard("?go");
  expect(help()).not.toBeInTheDocument();
  expect(followed).toEqual([]);

  await userEvent.click(screen.getByRole("button", { name: /^Your account/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Keyboard shortcuts" }));
  expect(screen.getByRole("checkbox", { name: "Use keyboard shortcuts" })).not.toBeChecked();
});
