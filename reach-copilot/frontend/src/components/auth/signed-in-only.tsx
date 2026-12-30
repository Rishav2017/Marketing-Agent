"use client";

import { Fragment, useEffect, type ReactNode } from "react";
import { signInPath } from "@/lib/auth/next-path";
import { currentPath, loadAfresh, useSession } from "@/lib/auth/session";
import { SessionPending } from "./session-pending";

/** Wrap every signed-in page in this. Others are sent to sign in, and come back afterwards. */
export function SignedInOnly({ children }: { children: ReactNode }) {
  const session = useSession();
  const user = session.data;

  useEffect(() => {
    if (user === null) void loadAfresh(signInPath(currentPath()));
  }, [user]);

  if (!user) return <SessionPending session={session} />;
  // The key drops all state on the page if the person changes.
  return <Fragment key={user.id}>{children}</Fragment>;
}
