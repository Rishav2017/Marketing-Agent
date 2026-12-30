import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Home } from "@/app/home";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createQueryClient } from "@/lib/api/query-client";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { Breadcrumbs } from "./breadcrumbs";
import { currentMark } from "./navigation";
import { OrganizationShell } from "./organization-shell";
import { sidebarScript } from "./sidebar-script";

const place = vi.hoisted(() => ({ pathname: "", organizationId: "", replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => place.pathname,
  useParams: () => ({ organizationId: place.organizationId }),
  useRouter: () => ({ replace: place.replace }),
}));

const ANALYST: Permission[] = ["view_organization", "view_analytics", "export_analytics"];
const REVIEWER: Permission[] = [
  "view_organization",
  "view_analytics",
  "view_work",
  "edit_drafts",
  "approve_drafts",
];
let unread: number | null;

beforeEach(() => {
  unread = 0;
  place.replace.mockReset();
  goTo("/organizations/a");
  localStorage.clear();
  delete document.documentElement.dataset.sidebar;
  vi.stubGlobal("fetch", async () =>
    unread === null ? new Response(null, { status: 403 }) : Response.json({ unread }),
  );
});

function goTo(pathname: string) {
  place.pathname = pathname;
  place.organizationId = pathname.split("/")[2];
}

/** `organizations` maps each id, also used as the name, to what the person may do there. */
function show(organizations: Record<string, Permission[]>, page = <OrganizationShell>Page</OrganizationShell>) {
  const client = createQueryClient();
  client.setQueryDefaults(["session"], { enabled: false });
  client.setQueryData(["session"], {
    id: "1",
    email: "ann@example.com",
    organizations: Object.entries(organizations).map(([id, permissions]) => ({
      id,
      name: `Company ${id}`,
      roles: [],
      permissions,
    })),
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>{page}</ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const sidebar = () => screen.getByRole("navigation", { name: "Main" });
const entries = () =>
  within(within(sidebar()).getByRole("list"))
    .getAllByRole("link")
    .map((link) => link.textContent);

it("offers an analyst only what they may read", async () => {
  show({ a: ANALYST });
  expect(entries()).toEqual(["Overview", "Analytics", "AI Visibility", "Team"]);
  await expectNoAccessibilityProblems();
});

it("offers a reviewer the work, but not integrations", () => {
  show({ a: REVIEWER });
  expect(entries()).toHaveLength(12);
  expect(entries()).not.toContain("Integrations");
});

it("marks the current page, and the entry a deeper page belongs to", () => {
  expect(currentMark("/o/a", "/o/a", "")).toBe("page");
  expect(currentMark("/o/a/team", "/o/a", "")).toBeUndefined();
  expect(currentMark("/o/a/team", "/o/a/team", "/team")).toBe("page");
  expect(currentMark("/o/a/team/1", "/o/a/team", "/team")).toBe("true");
  expect(currentMark("/o/a/teams", "/o/a/team", "/team")).toBeUndefined();
});

it("remembers a collapsed sidebar and keeps the names of its entries", async () => {
  const { unmount } = show({ a: ANALYST });
  await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(document.documentElement).toHaveAttribute("data-sidebar", "collapsed");
  unmount();

  // What the page does before its first paint.
  delete document.documentElement.dataset.sidebar;
  new Function(sidebarScript)();
  show({ a: ANALYST });
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "Analytics" })).toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("lists the person's organizations only when there are several", async () => {
  const { unmount } = show({ a: ANALYST });
  expect(screen.getByRole("banner")).toHaveTextContent("Company a");
  expect(screen.queryByRole("button", { name: /switch organization/ })).not.toBeInTheDocument();
  unmount();

  show({ a: ANALYST, b: REVIEWER });
  await userEvent.click(screen.getByRole("button", { name: "Company a, switch organization" }));
  expect(await screen.findByRole("menuitem", { name: "Company a" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("menuitem", { name: "Company b" })).toHaveAttribute("href", "/organizations/b");
});

it("shows the unread count, and a plain bell without one", async () => {
  unread = 3;
  const { unmount } = show({ a: ANALYST });
  expect(await screen.findByRole("link", { name: "Notifications, 3 unread" })).toHaveAttribute(
    "href",
    "/organizations/a/notifications",
  );
  unmount();
  unread = 100;
  const many = show({ a: ANALYST });
  expect(await screen.findByRole("link", { name: "Notifications, 100 or more unread" })).toHaveTextContent("99+");
  many.unmount();
  unread = null;
  show({ a: ANALYST });
  expect(screen.getByRole("link", { name: "Notifications" })).toBeInTheDocument();
});

it("shows the email, theme and sign out in the profile menu", async () => {
  show({ a: ANALYST });
  await userEvent.click(screen.getByRole("button", { name: "Your account, ann@example.com" }));
  expect(await screen.findByText("Signed in as ann@example.com")).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("menuitem", { name: "Use dark theme" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
});

it("shows no menus for an organization the person is not in", () => {
  goTo("/organizations/other");
  show({ a: ANALYST });
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This organization was not found");
  expect(screen.getByRole("link", { name: "Go to your organizations" })).toHaveAttribute("href", "/");
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  expect(screen.queryByText("Page")).not.toBeInTheDocument();
});

it("links to the pages above", async () => {
  render(<Breadcrumbs parents={[{ label: "Opportunities", href: "/o" }]} current="A thread" />);
  expect(screen.getByRole("link", { name: "Opportunities" })).toHaveAttribute("href", "/o");
  expect(screen.getByText("A thread")).toHaveAttribute("aria-current", "page");
  await expectNoAccessibilityProblems();
});

it("opens the only organization from the start page", async () => {
  show({ a: ANALYST }, <Home />);
  expect(screen.getByRole("status")).toHaveTextContent("Opening Company a");
  await waitFor(() => expect(place.replace).toHaveBeenCalledWith("/organizations/a"));
});

it("lets people choose between several organizations, and says when there is none", () => {
  const { unmount } = show({ a: ANALYST, b: REVIEWER }, <Home />);
  expect(screen.getByRole("link", { name: "Company b" })).toHaveAttribute("href", "/organizations/b");
  unmount();
  show({}, <Home />);
  expect(screen.getByRole("heading", { name: "You are not in an organization" })).toBeInTheDocument();
  expect(place.replace).not.toHaveBeenCalled();
});
