import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { savePracticeConnection } from "@/src/ads/google/connect";
import { authUrl, GOOGLE_ADS_CALLBACK_PATH, GOOGLE_ADS_STATE_COOKIE, googleAdsSettings } from "@/src/ads/google/oauth";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";

/** Step 1 of connecting Google Ads: send the signed-in user to Google's own sign-in and consent page. */
export async function GET() {
  const session = await requireSession();
  const settings = googleAdsSettings();
  if (!settings) redirect("/ads?error=not-configured");

  // Practice mode: no Google sign-in. A pretend account is connected.
  if (settings.practice) {
    await savePracticeConnection(getDeps().db, settings.encryptionKey, session);
    redirect("/ads?done=connected");
  }

  // The state value ties the callback to this browser, so a forged callback is rejected.
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(GOOGLE_ADS_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: settings.oauth.redirectUri.startsWith("https://"),
    path: GOOGLE_ADS_CALLBACK_PATH,
    maxAge: 600,
  });
  redirect(authUrl(settings.oauth, state));
}
