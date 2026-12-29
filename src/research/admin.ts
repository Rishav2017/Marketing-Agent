import { notFound } from "next/navigation";
import { requireSession, type Session } from "../auth";
import { env } from "../env";
import { isListed } from "./admins";

export const RESEARCH_CALLBACK_PATH = "/connect/research-tool/callback";
export const researchRedirectUri = () => new URL(RESEARCH_CALLBACK_PATH, env().MARKIE_APP_URL).toString();

/** Whether this email may change platform-wide settings. Listed in MARKIE_ADMIN_EMAILS. */
export const isAdminEmail = (email: string) => isListed(email, env().MARKIE_ADMIN_EMAILS);

/** The signed-in Markie admin, or a 404: the page does not exist for anyone else. */
export async function requireAdmin(): Promise<Session> {
  const session = await requireSession();
  if (!isAdminEmail(session.email)) notFound();
  return session;
}
