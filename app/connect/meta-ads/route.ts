import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { savePracticeConnection } from "@/src/ads/meta/connect";
import { authUrl, META_ADS_CALLBACK_PATH, META_ADS_STATE_COOKIE, metaAdsSettings } from "@/src/ads/meta/oauth";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";

/** Step 1 of connecting a Meta ad account: send the signed-in user to Facebook's own sign-in and consent page. */
export async function GET() {
  const session = await requireSession();
  const settings = metaAdsSettings();
  if (!settings) redirect("/ads/meta?error=not-configured");

  // Practice mode: no Facebook sign-in. A pretend ad account and Page are connected.
  if (settings.practice) {
    await savePracticeConnection(getDeps().db, settings.encryptionKey, session);
    redirect("/ads/meta?done=connected");
  }

  // The state value ties the callback to this browser, so a forged callback is rejected.
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(META_ADS_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: settings.oauth.redirectUri.startsWith("https://"),
    path: META_ADS_CALLBACK_PATH,
    maxAge: 600,
  });
  redirect(authUrl(settings.oauth, state));
}
