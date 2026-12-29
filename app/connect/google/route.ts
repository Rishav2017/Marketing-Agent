import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { authUrl } from "@/src/google/oauth";
import { GOOGLE_CALLBACK_PATH, googleSettings, STATE_COOKIE } from "@/src/google/settings";

/** Step 1 of connecting Google: send the signed-in user to Google's consent screen. */
export async function GET() {
  await requireSession();
  const settings = googleSettings();
  if (!settings) redirect("/google?error=not-configured");

  // The state value ties the callback to this browser, so a forged callback is rejected.
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: settings.oauth.redirectUri.startsWith("https://"),
    path: GOOGLE_CALLBACK_PATH,
    maxAge: 600,
  });
  redirect(authUrl(settings.oauth, state));
}
