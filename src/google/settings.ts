import { env } from "../env";
import type { GoogleSettings } from "./connection";

export const GOOGLE_CALLBACK_PATH = "/connect/google/callback";
export const STATE_COOKIE = "markie_google_state";

/** Google settings from env, or null when the integration is not configured. */
export function googleSettings(): GoogleSettings | null {
  const e = env();
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET || !e.MARKIE_ENCRYPTION_KEY) return null;
  return {
    encryptionKey: e.MARKIE_ENCRYPTION_KEY,
    oauth: {
      clientId: e.GOOGLE_CLIENT_ID,
      clientSecret: e.GOOGLE_CLIENT_SECRET,
      redirectUri: new URL(GOOGLE_CALLBACK_PATH, e.MARKIE_APP_URL).toString(),
    },
  };
}
