import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AdsRefused, AdsUnknown, createGoogleAdsApi } from "@/src/tools/google-ads";
import { beginConnection } from "@/src/ads/google/connect";
import { exchangeCode, GOOGLE_ADS_STATE_COOKIE, GoogleAdsAuthError, googleAdsSettings } from "@/src/ads/google/oauth";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Step 2: Google sends the user back here with a one-time code. */
export async function GET(request: Request) {
  const session = await requireSession();
  const settings = googleAdsSettings();
  // In practice mode nothing is exchanged with Google, so nothing should arrive here.
  if (!settings || settings.practice) redirect("/ads?error=not-configured");

  const url = new URL(request.url);
  const store = await cookies();
  const expected = store.get(GOOGLE_ADS_STATE_COOKIE)?.value ?? "";
  store.delete(GOOGLE_ADS_STATE_COOKIE);

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  // A cancel changes nothing.
  if (url.searchParams.get("error")) redirect("/ads?error=connect-denied");
  if (!expected || !state || !same(state, expected)) redirect("/ads?error=connect-state");
  if (!code) redirect("/ads?error=connect-denied");

  let outcome: string;
  try {
    const { refreshToken } = await exchangeCode(settings.oauth, code);
    const { accounts, blocked } = await createGoogleAdsApi(settings.oauth, settings.version).listAccounts(refreshToken);
    if (accounts.length === 0) {
      outcome = blocked > 0 ? "error=connect-test-only" : "error=connect-no-accounts";
    } else {
      const next = await beginConnection(getDeps().db, settings.encryptionKey, { orgId: session.orgId, userId: session.userId, refreshToken, accounts });
      outcome = next === "connected" ? "done=connected" : "done=choose-account";
    }
  } catch (err) {
    if (!(err instanceof GoogleAdsAuthError) && !(err instanceof AdsRefused) && !(err instanceof AdsUnknown)) throw err;
    outcome = "error=connect-failed";
  }
  redirect(`/ads?${outcome}`);
}
