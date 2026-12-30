import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { exchangeCode, LinkedInAuthError, LINKEDIN_STATE_COOKIE, linkedinSettings } from "@/src/linkedin/oauth";
import { saveConnection } from "@/src/linkedin/publish";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Step 2: LinkedIn sends the user back here with a one-time code. */
export async function GET(request: Request) {
  const session = await requireSession();
  const settings = linkedinSettings();
  // In practice mode nothing is exchanged with LinkedIn, so nothing should arrive here.
  if (!settings || settings.practice) redirect("/linkedin?error=not-configured");

  const url = new URL(request.url);
  const store = await cookies();
  const expected = store.get(LINKEDIN_STATE_COOKIE)?.value ?? "";
  store.delete(LINKEDIN_STATE_COOKIE);

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!expected || !state || !same(state, expected)) redirect("/linkedin?error=connect-state");
  if (url.searchParams.get("error") || !code) redirect("/linkedin?error=connect-denied");

  let outcome = "done=connected";
  try {
    const grant = await exchangeCode(settings.oauth, code);
    // The connection belongs to the person who is signed in to Markie right now.
    await saveConnection(getDeps().db, settings.encryptionKey, { orgId: session.orgId, userId: session.userId, ...grant });
  } catch (err) {
    if (!(err instanceof LinkedInAuthError)) throw err;
    outcome = `error=${err.code === "missing_scopes" ? "connect-scopes" : "connect-failed"}`;
  }
  redirect(`/linkedin?${outcome}`);
}
