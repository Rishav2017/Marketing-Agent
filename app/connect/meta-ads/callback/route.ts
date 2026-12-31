import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AdsRefused, AdsUnknown } from "@/src/tools/google-ads";
import { createMetaAdsApi } from "@/src/tools/meta-ads";
import { beginConnection } from "@/src/ads/meta/connect";
import { META_ADS_STATE_COOKIE, metaAdsSettings } from "@/src/ads/meta/oauth";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { exchangeCode, FacebookAuthError } from "@/src/facebook/oauth";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Step 2: Facebook sends the user back here with a one-time code. */
export async function GET(request: Request) {
  const session = await requireSession();
  const settings = metaAdsSettings();
  // In practice mode nothing is exchanged with Meta, so nothing should arrive here.
  if (!settings || settings.practice) redirect("/ads/meta?error=not-configured");

  const url = new URL(request.url);
  const store = await cookies();
  const expected = store.get(META_ADS_STATE_COOKIE)?.value ?? "";
  store.delete(META_ADS_STATE_COOKIE);

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  // Facebook's cancel redirect may come without the state value, so a cancel is recognised first. It changes nothing.
  if (url.searchParams.get("error")) redirect("/ads/meta?error=connect-denied");
  if (!expected || !state || !same(state, expected)) redirect("/ads/meta?error=connect-state");
  if (!code) redirect("/ads/meta?error=connect-denied");

  let outcome: string;
  try {
    // The long-lived kind of sign-in, which lasts about 60 days.
    const { userToken } = await exchangeCode(settings.oauth, code);
    const api = createMetaAdsApi(settings.oauth.version);
    const [accounts, pages] = [await api.listAccounts(userToken), await api.listPages(userToken)];
    if (accounts.length === 0) outcome = "error=connect-no-accounts";
    else if (pages.length === 0) outcome = "error=connect-no-pages";
    else {
      const next = await beginConnection(getDeps().db, settings.encryptionKey, { orgId: session.orgId, userId: session.userId, token: userToken, accounts, pages });
      outcome = next === "connected" ? "done=connected" : "done=choose";
    }
  } catch (err) {
    if (!(err instanceof FacebookAuthError) && !(err instanceof AdsRefused) && !(err instanceof AdsUnknown)) throw err;
    outcome = "error=connect-failed";
  }
  redirect(`/ads/meta?${outcome}`);
}
