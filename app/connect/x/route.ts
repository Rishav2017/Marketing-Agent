import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { authUrl, pkce, X_CALLBACK_PATH, X_STATE_COOKIE, xSettings } from "@/src/x/oauth";
import { savePracticeConnection } from "@/src/x/publish";

/** Step 1 of connecting X: send the signed-in user to X's own sign-in and consent page. */
export async function GET() {
  const session = await requireSession();
  const settings = xSettings();
  if (!settings) redirect("/x?error=not-configured");

  // Practice mode: no X sign-in. A pretend account is connected.
  if (settings.practice) {
    await savePracticeConnection(getDeps().db, settings.encryptionKey, { orgId: session.orgId, userId: session.userId });
    redirect("/x?done=connected");
  }

  // The state ties the callback to this browser, and the PKCE verifier proves to X that the
  // code is being redeemed by whoever started the sign-in. Both stay in an http-only cookie.
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = pkce();
  (await cookies()).set(X_STATE_COOKIE, `${state}.${verifier}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: settings.oauth.redirectUri.startsWith("https://"),
    path: X_CALLBACK_PATH,
    maxAge: 600,
  });
  redirect(authUrl(settings.oauth, state, challenge));
}
