import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { authUrl, FACEBOOK_CALLBACK_PATH, FACEBOOK_STATE_COOKIE, facebookSettings } from "@/src/facebook/oauth";
import { savePracticeConnection } from "@/src/facebook/publish";

/** Step 1 of connecting Facebook: send the signed-in user to Facebook's own sign-in and consent page. */
export async function GET() {
  const session = await requireSession();
  const settings = facebookSettings();
  if (!settings) redirect("/facebook?error=not-configured");

  // Practice mode: no Facebook sign-in. A pretend Page is connected.
  if (settings.practice) {
    await savePracticeConnection(getDeps().db, settings.encryptionKey, session);
    redirect("/facebook?done=connected");
  }

  // The state value ties the callback to this browser, so a forged callback is rejected.
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(FACEBOOK_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: settings.oauth.redirectUri.startsWith("https://"),
    path: FACEBOOK_CALLBACK_PATH,
    maxAge: 600,
  });
  redirect(authUrl(settings.oauth, state));
}
