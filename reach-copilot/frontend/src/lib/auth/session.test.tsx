import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { expectNoAccessibilityProblems } from "@/test/axe";

const ann = { id: "1", email: "ann@example.com", organizations: [] };
const bob = { id: "2", email: "bob@example.com", organizations: [] };

const replace = vi.fn();
/** Who the backend thinks is signed in, or a status code for a failure. */
let person: typeof ann | null | 500;

beforeEach(() => {
  person = ann;
  replace.mockReset();
  vi.stubGlobal("location", { pathname: "/team", search: "?page=2", replace });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/sign-out")) return new Response(null, { status: 204 });
    if (person === 500) return new Response(null, { status: 500 });
    if (!person) {
      const error = { code: "sign_in_required", message: "Sign in first" };
      return Response.json({ error }, { status: 401 });
    }
    return Response.json(url.endsWith("/auth/me") ? person : `Secret of ${person.email}`);
  });
});

async function show() {
  // A page is left only once, so every test loads the modules afresh, as a browser would.
  vi.resetModules();
  const { api } = await import("@/lib/api/client");
  const { createQueryClient } = await import("@/lib/api/query-client");
  const { SignedInOnly } = await import("@/components/auth/signed-in-only");
  const session = await import("./session");
  const client = createQueryClient();
  const stop = session.watchSession(client);

  function Secret() {
    const { data } = useQuery({
      queryKey: ["secret"],
      queryFn: () => api.get("/secret", z.string()),
    });
    return <p>{data}</p>;
  }

  const view = render(
    <QueryClientProvider client={client}>
      <SignedInOnly>
        <Secret />
      </SignedInOnly>
    </QueryClientProvider>,
  );
  return { client, session, close: () => (view.unmount(), stop()) };
}

it("sends people who are not signed in to sign in, and back afterwards", async () => {
  person = null;
  const { close } = await show();
  expect(screen.getByRole("status")).toHaveTextContent("Loading your account");
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in?next=%2Fteam%3Fpage%3D2"));
  close();
});

it("forgets everything when any request finds the session ended", async () => {
  const { client, close } = await show();
  await screen.findByText("Secret of ann@example.com");
  person = null;

  await act(() => client.refetchQueries({ queryKey: ["secret"] }));

  await waitFor(() => expect(replace).toHaveBeenCalledOnce());
  expect(screen.queryByText(/Secret/)).not.toBeInTheDocument();
  expect(client.getQueryData(["secret"])).toBeUndefined();
  close();
});

it("signs out without offering the same page to the next person", async () => {
  const { client, session, close } = await show();
  await screen.findByText("Secret of ann@example.com");
  person = null;

  act(() => void session.signOut(client));

  await waitFor(() => expect(screen.queryByText(/Secret/)).not.toBeInTheDocument());
  expect(replace.mock.calls).toEqual([["/sign-in"]]);
  close();
});

it("loads the page afresh when someone else signs in from another tab", async () => {
  const { close } = await show();
  await screen.findByText("Secret of ann@example.com");
  person = bob;

  const otherTab = new BroadcastChannel("reach-session");
  otherTab.postMessage("changed");

  await waitFor(() => expect(replace).toHaveBeenCalledWith("/team?page=2"));
  otherTab.close();
  close();
});

it("offers to try again when the account could not be loaded", async () => {
  person = 500;
  const { close } = await show();
  const retry = await screen.findByRole("button", { name: "Try again" }, { timeout: 5000 });
  expect(replace).not.toHaveBeenCalled();
  await expectNoAccessibilityProblems();
  person = ann;
  act(() => retry.click());
  await screen.findByText("Secret of ann@example.com");
  close();
}, 10_000);
