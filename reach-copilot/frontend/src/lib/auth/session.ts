import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api, ApiError, onSignedOut } from "@/lib/api/client";
import { roleSchema } from "@/lib/roles";
import { forgetInvitation } from "./invitation";

const currentUser = z.object({
  id: z.string(),
  email: z.string(),
  organizations: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      roles: z.array(roleSchema),
      // Decided by the backend. See src/reach_copilot/organizations/permissions.py.
      permissions: z.array(z.string()),
    }),
  ),
});

export type CurrentUser = z.infer<typeof currentUser>;

const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: async ({ client, signal }): Promise<CurrentUser | null> => {
    const before = client.getQueryData<CurrentUser | null>(["session"]);
    try {
      const user = await api.get("/auth/me", currentUser, { signal });
      // Someone else signed in from another tab.
      if (before && before.id !== user.id) void loadAfresh(currentPath());
      return user;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  // Report a lost connection instead of waiting silently.
  networkMode: "always",
  refetchOnWindowFocus: "always",
});

/** Who is signed in. `data` is null when nobody is, and undefined until known. */
export function useSession() {
  return useQuery(sessionQuery);
}

export function currentPath() {
  return window.location.pathname + window.location.search;
}

let leaving = false;

/**
 * Goes to a page of this site with a full page load. Used whenever the signed-in person
 * changes, so nothing of theirs stays in memory: not cached data, and not the earlier pages
 * that Next.js keeps hidden. The first call wins. The promise never settles.
 */
export function loadAfresh(path: string): Promise<never> {
  if (!leaving) {
    leaving = true;
    // The browser may bring this page back, as it was, with its Back button.
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) window.location.reload();
    });
    window.location.replace(path);
  }
  return new Promise(() => {});
}

const CHANNEL = "reach-session";

function tellOtherTabs() {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage("changed");
  channel.close();
}

async function forgetPerson(client: QueryClient) {
  await client.cancelQueries();
  client.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== sessionQuery.queryKey[0] });
  client.getMutationCache().clear();
  client.setQueryData(sessionQuery.queryKey, null);
}

/** Keeps this tab right when a session ends, or changes in another tab. */
export function watchSession(client: QueryClient) {
  const stopListening = onSignedOut(() => {
    if (client.getQueryData(sessionQuery.queryKey)) void forgetPerson(client);
  });
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = () => void client.invalidateQueries({ queryKey: sessionQuery.queryKey });
  return () => {
    stopListening();
    channel.close();
  };
}

/** Call after the server has started or ended a session, or changed their organizations. */
export function continueAt(path: string) {
  tellOtherTabs();
  return loadAfresh(path);
}

/**
 * Ends the session. Throws an ApiError, changing nothing, if the server did not end it.
 * An invitation is kept only for someone who changes accounts to open it.
 */
export async function signOut(client: QueryClient, { keepInvitation = false } = {}) {
  await api.post("/auth/sign-out", z.undefined());
  if (!keepInvitation) forgetInvitation();
  tellOtherTabs();
  await forgetPerson(client);
  return loadAfresh("/sign-in");
}
