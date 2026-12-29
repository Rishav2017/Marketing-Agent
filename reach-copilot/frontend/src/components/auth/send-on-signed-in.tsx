"use client";

import { useEffect } from "react";
import { INVITATION_PATH, rememberedInvitation } from "@/lib/auth/invitation";
import { safeNextPath } from "@/lib/auth/next-path";
import { loadAfresh, useSession } from "@/lib/auth/session";

/** Where to go once signed in: the checked `next` address, or a waiting invitation. */
export function nextPath() {
  const next = new URLSearchParams(window.location.search).get("next");
  return next === null && rememberedInvitation() ? INVITATION_PATH : safeNextPath(next);
}

/** Sends people who are signed in already to where they were going. */
export function SendOnSignedIn() {
  const { data: user } = useSession();

  useEffect(() => {
    if (user) void loadAfresh(nextPath());
  }, [user]);

  return null;
}
