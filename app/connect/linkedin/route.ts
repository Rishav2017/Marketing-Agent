import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { authUrl, LINKEDIN_CALLBACK_PATH, LINKEDIN_STATE_COOKIE, linkedinSettings, PRACTICE_MEMBER, PRACTICE_NAME } from "@/src/linkedin/oauth";
import { saveConnection } from "@/src/linkedin/publish";

/** Step 1 of connecting LinkedIn: send the signed-in user to LinkedIn's own sign-in and consent page. */
export async function GET() {
  const session = await requireSession();
  const settings = linkedinSettings();
  if (!settings) redirect("/linkedin?error=not-configured");

  // Practice mode: no LinkedIn sign-in. A pretend account is connected, lasting 60 days like a real one.
  if (settings.practice) {
    await saveConnection(getDeps().db, settings.encryptionKey, {
      orgId: session.orgId,
      userId: session.userId,
      accessToken: "practice",
      expiresAt: new Date(Date.now() + 60 * 86_400_000),
      scopes: [],
      memberSub: PRACTICE_MEMBER,
      memberName: PRACTICE_NAME,
    });
    redirect("/linkedin?done=connected");
  }

  // The state value ties the callback to this browser, so a forged callback is rejected.
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(LINKEDIN_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: settings.oauth.redirectUri.startsWith("https://"),
    path: LINKEDIN_CALLBACK_PATH,
    maxAge: 600,
  });
  redirect(authUrl(settings.oauth, state));
}
