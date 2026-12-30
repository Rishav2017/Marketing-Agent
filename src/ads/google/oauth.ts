import { env } from "../../env";
import { practiceAllowed } from "../../linkedin/oauth";

export const GOOGLE_ADS_CALLBACK_PATH = "/connect/google-ads/callback";
export const GOOGLE_ADS_STATE_COOKIE = "markie_google_ads_state";
/** The one permission Google has for its Ads API. It covers managing campaigns; Markie only ever creates paused ones. */
export const GOOGLE_ADS_SCOPE = "https://www.googleapis.com/auth/adwords";

export type GoogleAdsOAuthConfig = { clientId: string; clientSecret: string; redirectUri: string; fetch?: typeof fetch };
export type GoogleAdsSettings = {
  oauth: GoogleAdsOAuthConfig;
  /** The Google Ads API version requests are sent to, such as "v26". */
  version: string;
  encryptionKey: string;
  dailySends: number;
  /** Connecting, checking and sending are simulated; nothing reaches Google. */
  practice: boolean;
};

/** Google Ads settings from env, or null when sending to Google Ads is not set up. Uses the same Google app as Search Console. */
export function googleAdsSettings(): GoogleAdsSettings | null {
  const e = env();
  if (!e.MARKIE_ENCRYPTION_KEY) return null;
  const settings = (practice: boolean, clientId: string, clientSecret: string): GoogleAdsSettings => ({
    oauth: { clientId, clientSecret, redirectUri: new URL(GOOGLE_ADS_CALLBACK_PATH, e.MARKIE_APP_URL).toString() },
    version: e.GOOGLE_ADS_API_VERSION,
    encryptionKey: e.MARKIE_ENCRYPTION_KEY!,
    dailySends: e.MARKIE_ADS_DAILY_SENDS,
    practice,
  });
  if (practiceAllowed(e.MARKIE_GOOGLE_ADS_PRACTICE, process.env.NODE_ENV)) return settings(true, "", "");
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
  return settings(false, e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET);
}

export function authUrl(cfg: GoogleAdsOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: GOOGLE_ADS_SCOPE,
    state,
    access_type: "offline", // a refresh token is needed
    prompt: "consent", // and Google returns one only when consent is shown
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export class GoogleAdsAuthError extends Error {
  constructor(
    public code: string,
    description = "",
  ) {
    super(`Google sign-in failed (${code})${description ? `: ${description}` : ""}`);
  }
}

type TokenResponse = { access_token?: string; refresh_token?: string; scope?: string; error?: string; error_description?: string };

/** One request to Google's token address. The body holds secrets, so it is never logged or put in an error. */
async function token(cfg: GoogleAdsOAuthConfig, body: Record<string, string>): Promise<TokenResponse> {
  let res: Response;
  try {
    res = await (cfg.fetch ?? fetch)("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...body }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new GoogleAdsAuthError("no_answer", "Google did not answer");
  }
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || json.error) throw new GoogleAdsAuthError(json.error ?? `http_${res.status}`, (json.error_description ?? "").slice(0, 200));
  return json;
}

/** Swap the one-time code from the callback for the long-lived sign-in. */
export async function exchangeCode(cfg: GoogleAdsOAuthConfig, code: string): Promise<{ refreshToken: string }> {
  const t = await token(cfg, { code, grant_type: "authorization_code", redirect_uri: cfg.redirectUri });
  if (!t.refresh_token) throw new GoogleAdsAuthError("no_refresh_token", "Google did not return a refresh token");
  if (!(t.scope ?? "").split(" ").includes(GOOGLE_ADS_SCOPE)) throw new GoogleAdsAuthError("missing_scope", "The Google Ads permission was not granted");
  return { refreshToken: t.refresh_token };
}

/** A short-lived token for one request. Fails with code "invalid_grant" when Google no longer accepts the sign-in. */
export async function accessToken(cfg: GoogleAdsOAuthConfig, refreshToken: string): Promise<string> {
  const t = await token(cfg, { refresh_token: refreshToken, grant_type: "refresh_token" });
  if (!t.access_token) throw new GoogleAdsAuthError("no_access_token");
  return t.access_token;
}

/** Best effort: tell Google to forget the sign-in when the organisation disconnects. */
export async function revoke(cfg: GoogleAdsOAuthConfig, refreshToken: string) {
  await (cfg.fetch ?? fetch)("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refreshToken }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
}
