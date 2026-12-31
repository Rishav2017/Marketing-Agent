import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { exchangeCode, X_STATE_COOKIE, XAuthError, xSettings } from "@/src/x/oauth";
import { saveConnection } from "@/src/x/publish";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Step 2: X sends the user back here with a one-time code (valid for about half a minute). */
export async function GET(request: Request) {
  const session = await requireSession();
  const settings = xSettings();
  // In practice mode nothing is exchanged with X, so nothing should arrive here.
  if (!settings || settings.practice) redirect("/x?error=not-configured");

  const url = new URL(request.url);
  const store = await cookies();
  const [expected = "", verifier = ""] = (store.get(X_STATE_COOKIE)?.value ?? "").split(".");
  store.delete(X_STATE_COOKIE);

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!expected || !verifier || !state || !same(state, expected)) redirect("/x?error=connect-state");
  if (url.searchParams.get("error") || !code) redirect("/x?error=connect-denied");

  let outcome = "done=connected";
  try {
    const grant = await exchangeCode(settings.oauth, code, verifier);
    // The connection belongs to the person who is signed in to Markie right now.
    await saveConnection(getDeps().db, settings.encryptionKey, { orgId: session.orgId, userId: session.userId, ...grant });
  } catch (err) {
    if (!(err instanceof XAuthError)) throw err;
    outcome = `error=${err.code === "missing_scopes" ? "connect-scopes" : "connect-failed"}`;
  }
  redirect(`/x?${outcome}`);
}
