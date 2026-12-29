import type { ReactNode } from "react";
import { z } from "zod";
import { api } from "@/lib/api/client";

const accepted = z.object({ message: z.string() });

async function requestLink(path: `/${string}`, email: string) {
  await api.post(path, accepted, { email });
}

/** The two kinds of link sent by email. Neither text says whether the address has an account. */
export const emailLinks = {
  confirm: {
    request: (email: string) => requestLink("/auth/verify-email/request", email),
    sent: (email: ReactNode) => (
      <p>If {email} still needs to be confirmed, we have sent it a new link.</p>
    ),
  },
  reset: {
    request: (email: string) => requestLink("/auth/reset-password/request", email),
    sent: (email: ReactNode) => (
      <p>If {email} has an account, we have sent it a link to choose a new password.</p>
    ),
  },
};

export type EmailLink = keyof typeof emailLinks;

export async function signUp(values: { email: string; password: string; organization_name?: string }) {
  await api.post("/auth/sign-up", accepted, values);
}

export async function signIn(values: { email: string; password: string }) {
  await api.post("/auth/sign-in", z.undefined(), values);
}

export async function confirmEmail(values: { token: string; password: string }) {
  await api.post("/auth/verify-email", z.undefined(), values);
}

export async function resetPassword(values: { token: string; password: string }) {
  await api.post("/auth/reset-password", z.undefined(), values);
}
