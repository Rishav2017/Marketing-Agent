import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { saveConnection } from "@/src/google/connection";
import { exchangeCode, GoogleAuthError } from "@/src/google/oauth";
import { googleSettings, STATE_COOKIE } from "@/src/google/settings";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Step 2: Google sends the user back here with a one-time code. */
export async function GET(request: Request) {
  const session = await requireSession();
  const settings = googleSettings();
  if (!settings) redirect("/google?error=not-configured");

  const url = new URL(request.url);
  const store = await cookies();
  const expected = store.get(STATE_COOKIE)?.value ?? "";
  store.delete(STATE_COOKIE);

  if (url.searchParams.get("error")) redirect("/google?error=denied");
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!expected || !state || !same(state, expected) || !code) redirect("/google?error=state");

  let outcome = "connected=1";
  try {
    const tokens = await exchangeCode(settings.oauth, code);
    await saveConnection(getDeps().db, settings, { orgId: session.orgId, userId: session.userId, ...tokens });
  } catch (err) {
    if (!(err instanceof GoogleAuthError)) throw err;
    outcome = `error=${err.code === "missing_scopes" ? "scopes" : "exchange"}`;
  }
  redirect(`/google?${outcome}`);
}
