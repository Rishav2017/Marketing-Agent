import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { createQueryClient } from "@/lib/api/query-client";
import { rememberedInvitation } from "@/lib/auth/invitation";
import { expectNoAccessibilityProblems } from "@/test/axe";

const ann = { id: "1", email: "ann@example.com", organizations: [] };
const preview = { organization_name: "Acme", roles: ["reviewer"], already_member: false };
const replace = vi.fn();
const fetchMock = vi.fn<typeof fetch>();
let signedIn: boolean;
let invitation: typeof preview | null;

beforeEach(() => {
  signedIn = true;
  invitation = preview;
  sessionStorage.clear();
  window.reachLinkToken = "secret-token";
  replace.mockReset();
  vi.stubGlobal("location", { pathname: "/invitation", search: "", hash: "", replace });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    const refuse = (status: number, code: string) =>
      Response.json({ error: { code, message: "No" } }, { status });
    if (url.endsWith("/sign-out")) return new Response(null, { status: 204 });
    if (!signedIn) return refuse(401, "sign_in_required");
    if (url.endsWith("/auth/me")) return Response.json(ann);
    if (!invitation) return refuse(404, "invitation_not_found");
    return Response.json(url.endsWith("/accept") ? { id: "o1" } : invitation);
  });
  vi.stubGlobal("fetch", fetchMock);
});

async function show() {
  // A page is left only once, so every test loads the modules afresh, as a browser would.
  vi.resetModules();
  const { InvitationPage } = await import("./invitation");
  render(
    <QueryClientProvider client={createQueryClient()}>
      <InvitationPage />
    </QueryClientProvider>,
  );
}

it("remembers the invitation while the person signs in", async () => {
  signedIn = false;
  await show();
  const signUp = await screen.findByRole("link", { name: "Create an account" });
  expect(signUp).toHaveAttribute("href", "/sign-up");
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  expect(rememberedInvitation()).toBe("secret-token");
  expect(window.reachLinkToken).toBeUndefined();
  await expectNoAccessibilityProblems();
});

it("shows what is offered, joins and forgets the invitation", async () => {
  await show();
  expect(await screen.findByRole("heading", { name: "Join Acme" })).toBeInTheDocument();
  expect(screen.getByText("Reviewer.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Join the organization" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/organizations/o1"));
  expect(rememberedInvitation()).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("secret-token"))).toBe(false);
});

it("opens the organization of someone who is a member already", async () => {
  invitation = { ...preview, already_member: true };
  await show();
  expect(await screen.findByRole("heading", { name: /already a member of Acme/ })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Open the organization" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/organizations/o1"));
});

it("keeps an invitation for another address while the person changes accounts", async () => {
  invitation = null;
  await show();
  expect(await screen.findByRole("heading", { name: /does not work for you/ })).toBeVisible();
  expect(screen.getByText("ann@example.com")).toBeInTheDocument();
  await expectNoAccessibilityProblems();
  await userEvent.click(screen.getByRole("button", { name: "Use another account" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
  expect(rememberedInvitation()).toBe("secret-token");
});

it("says when an invitation stops working at the last moment", async () => {
  await show();
  const join = await screen.findByRole("button", { name: "Join the organization" });
  invitation = null;
  await userEvent.click(join);
  expect(await screen.findByRole("heading", { name: /does not work for you/ })).toBeVisible();
});

it("explains itself without a link", async () => {
  delete window.reachLinkToken;
  await show();
  expect(await screen.findByText(/Open the link in your invitation email/)).toBeInTheDocument();
});
