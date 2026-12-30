import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { exchangeCode, FacebookAuthError, FACEBOOK_STATE_COOKIE, facebookSettings, listPages } from "@/src/facebook/oauth";
import { beginConnection } from "@/src/facebook/publish";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Step 2: Facebook sends the user back here with a one-time code. */
export async function GET(request: Request) {
  const session = await requireSession();
  const settings = facebookSettings();
  // In practice mode nothing is exchanged with Facebook, so nothing should arrive here.
  if (!settings || settings.practice) redirect("/facebook?error=not-configured");

  const url = new URL(request.url);
  const store = await cookies();
  const expected = store.get(FACEBOOK_STATE_COOKIE)?.value ?? "";
  store.delete(FACEBOOK_STATE_COOKIE);

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  // Facebook's cancel redirect may come without the state value, so a cancel is recognised first. It changes nothing.
  if (url.searchParams.get("error")) redirect("/facebook?error=connect-denied");
  if (!expected || !state || !same(state, expected)) redirect("/facebook?error=connect-state");
  if (!code) redirect("/facebook?error=connect-denied");

  let outcome: string;
  try {
    const { userToken } = await exchangeCode(settings.oauth, code);
    const pages = await listPages(settings.oauth, userToken);
    if (pages.length === 0) {
      outcome = "error=connect-no-pages";
    } else {
      const next = await beginConnection(getDeps().db, settings.encryptionKey, { orgId: session.orgId, userId: session.userId, userToken, pages });
      outcome = next === "connected" ? "done=connected" : "done=choose-page";
    }
  } catch (err) {
    if (!(err instanceof FacebookAuthError)) throw err;
    outcome = "error=connect-failed";
  }
  redirect(`/facebook?${outcome}`);
}
