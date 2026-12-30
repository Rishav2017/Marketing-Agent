import { useEffect, useSyncExternalStore } from "react";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { roleSchema } from "@/lib/roles";
import { useLinkToken } from "./use-link-token";

export const INVITATION_PATH = "/invitation";

/**
 * Signing in or up loads new pages, so the token of an invitation is kept for this tab until
 * it is used or turned down. It is never part of an address.
 */
const STORAGE_KEY = "reach-invitation";

const listeners = new Set<() => void>();

export function rememberedInvitation(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // Storage is blocked: the link has to be opened again after signing in.
  }
}

function rememberInvitation(token: string) {
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    return;
  }
  listeners.forEach((listener) => listener());
}

export function forgetInvitation() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether this person came through an invitation that is still waiting. */
export function useHasInvitation() {
  return useSyncExternalStore(
    subscribe,
    () => rememberedInvitation() !== null,
    () => false,
  );
}

/** The token from the link or from earlier in this tab. Undefined until known, null for none. */
export function useInvitationToken() {
  const [linkToken, forgetLink] = useLinkToken();
  const remembered = useSyncExternalStore(subscribe, rememberedInvitation, () => null);

  useEffect(() => {
    if (linkToken) rememberInvitation(linkToken);
  }, [linkToken]);

  function forget() {
    forgetLink();
    forgetInvitation();
  }

  return [linkToken === undefined ? undefined : (linkToken ?? remembered), forget] as const;
}

const invitationPreview = z.object({
  organization_name: z.string(),
  roles: z.array(roleSchema),
  already_member: z.boolean(),
});

export function previewInvitation(token: string, signal: AbortSignal) {
  return api.post("/invitations/preview", invitationPreview, { token }, { signal });
}

/** Safe to repeat. Returns the organization. */
export function acceptInvitation(token: string) {
  return api.post("/invitations/accept", z.object({ id: z.string() }), { token });
}
