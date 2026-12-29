/** Read-only access to Search Console and Analytics, plus the account's email. */
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/analytics.readonly",
];
export const REQUIRED_SCOPES = GOOGLE_SCOPES.slice(2);

export type GoogleOAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: typeof fetch;
};

export function authUrl(cfg: GoogleOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    state,
    access_type: "offline", // we need a refresh token
    prompt: "consent", // and Google only returns one when consent is shown
    include_granted_scopes: "true",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
};

async function token(cfg: GoogleOAuthConfig, body: Record<string, string>): Promise<TokenResponse> {
  const res = await (cfg.fetch ?? fetch)("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || json.error) {
    // Google's error text is safe to show; never include the request body (it holds secrets).
    throw new GoogleAuthError(json.error ?? `http_${res.status}`, json.error_description ?? "");
  }
  return json;
}

export class GoogleAuthError extends Error {
  constructor(
    public code: string,
    description: string,
  ) {
    super(`Google sign-in failed (${code})${description ? `: ${description}` : ""}`);
  }
}

/** Email claim from an ID token we just received directly from Google over TLS. */
function emailFromIdToken(idToken: string | undefined): string {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : "unknown";
  } catch {
    return "unknown";
  }
}

/** Swap the one-time code from the callback for tokens. */
export async function exchangeCode(cfg: GoogleOAuthConfig, code: string) {
  const t = await token(cfg, { code, grant_type: "authorization_code", redirect_uri: cfg.redirectUri });
  if (!t.refresh_token) throw new GoogleAuthError("no_refresh_token", "Google did not return a refresh token");
  const scopes = (t.scope ?? "").split(" ").filter(Boolean);
  const missing = REQUIRED_SCOPES.filter((s) => !scopes.includes(s));
  if (missing.length) {
    throw new GoogleAuthError("missing_scopes", "Search Console and Analytics access must both be ticked");
  }
  return { refreshToken: t.refresh_token, scopes, email: emailFromIdToken(t.id_token) };
}

/** A short-lived access token for API calls. */
export async function refreshAccessToken(cfg: GoogleOAuthConfig, refreshToken: string): Promise<string> {
  const t = await token(cfg, { refresh_token: refreshToken, grant_type: "refresh_token" });
  if (!t.access_token) throw new GoogleAuthError("no_access_token", "");
  return t.access_token;
}

/** Best effort: tell Google to invalidate the grant when the user disconnects. */
export async function revoke(cfg: GoogleOAuthConfig, refreshToken: string) {
  await (cfg.fetch ?? fetch)("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refreshToken }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
}
