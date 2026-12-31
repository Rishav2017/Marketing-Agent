import { createHash, randomBytes } from "node:crypto";
import { env } from "../env";
import { practiceAllowed } from "../linkedin/oauth";

export const X_CALLBACK_PATH = "/connect/x/callback";
export const X_STATE_COOKIE = "markie_x_state";
/**
 * Post as the person (tweet.write), read who they are (users.read, with tweet.read as X's
 * /2/users/me asks), and stay connected without asking again every two hours (offline.access).
 */
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access"];
const POST_SCOPE = "tweet.write";

const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const TOKEN_URL = "https://api.x.com/2/oauth2/token";
const ME_URL = "https://api.x.com/2/users/me?user.fields=id,name,username";

export type XOAuthConfig = { clientId: string; clientSecret: string; redirectUri: string; fetch?: typeof fetch };
export type XSettings = {
  oauth: XOAuthConfig;
  encryptionKey: string;
  dailyPosts: number;
  /** Connecting and posting are simulated; nothing reaches X. */
  practice: boolean;
};

/** The account id a practice connection carries. Never a real X id. */
export const PRACTICE_X_USER = "practice";
export const PRACTICE_X_NAME = "Practice account";

/** X settings from env, or null when direct posting is not set up. */
export function xSettings(): XSettings | null {
  const e = env();
  if (!e.MARKIE_ENCRYPTION_KEY) return null;
  const redirectUri = new URL(X_CALLBACK_PATH, e.MARKIE_APP_URL).toString();
  const base = { encryptionKey: e.MARKIE_ENCRYPTION_KEY, dailyPosts: e.MARKIE_X_DAILY_POSTS };
  if (practiceAllowed(e.MARKIE_X_PRACTICE, process.env.NODE_ENV)) return { ...base, practice: true, oauth: { clientId: "", clientSecret: "", redirectUri } };
  if (!e.X_CLIENT_ID || !e.X_CLIENT_SECRET) return null;
  return { ...base, practice: false, oauth: { clientId: e.X_CLIENT_ID, clientSecret: e.X_CLIENT_SECRET, redirectUri } };
}

/** A fresh PKCE pair: the verifier stays in this browser's cookie, its SHA-256 goes to X. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authUrl(cfg: XOAuthConfig, state: string, challenge: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: X_SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${AUTHORIZE_URL}?${params}`;
}

export class XAuthError extends Error {
  constructor(
    public code: string,
    description = "",
  ) {
    super(`X sign-in failed (${code})${description ? `: ${description}` : ""}`);
  }
}

export type XTokens = { accessToken: string; refreshToken: string | null; expiresAt: Date; scopes: string[] };
export type XGrant = XTokens & { xUserId: string; username: string; name: string };

/** One request to X's token endpoint, as a confidential client (the app's id and secret in the Authorization header). */
async function token(cfg: XOAuthConfig, form: Record<string, string>, now: Date): Promise<XTokens> {
  const res = await (cfg.fetch ?? fetch)(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64")}`,
    },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(30_000),
  });
  const t = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
  // X's error text is safe to show; never include the request (it holds secrets).
  if (!res.ok || t.error || !t.access_token) throw new XAuthError(t.error ?? `http_${res.status}`, typeof t.error_description === "string" ? t.error_description.slice(0, 200) : "");
  const seconds = typeof t.expires_in === "number" && t.expires_in > 0 ? t.expires_in : 0;
  if (!seconds) throw new XAuthError("no_expiry");
  return {
    accessToken: t.access_token,
    refreshToken: typeof t.refresh_token === "string" && t.refresh_token ? t.refresh_token : null,
    expiresAt: new Date(now.getTime() + seconds * 1000),
    scopes: (t.scope ?? "").split(/[\s,]+/).filter(Boolean),
  };
}

/** Swap the one-time code from the callback for tokens, and ask X whose account it is. */
export async function exchangeCode(cfg: XOAuthConfig, code: string, verifier: string, now = new Date()): Promise<XGrant> {
  const tokens = await token(cfg, { grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: verifier }, now);
  if (!tokens.scopes.includes(POST_SCOPE)) throw new XAuthError("missing_scopes", "permission to post was not given");

  const who = await (cfg.fetch ?? fetch)(ME_URL, { headers: { authorization: `Bearer ${tokens.accessToken}` }, signal: AbortSignal.timeout(30_000) });
  const me = ((await who.json().catch(() => ({}))) as { data?: { id?: unknown; name?: unknown; username?: unknown } }).data ?? {};
  if (!who.ok || typeof me.id !== "string" || !/^\d{1,30}$/.test(me.id) || typeof me.username !== "string" || !/^\w{1,30}$/.test(me.username)) {
    throw new XAuthError("no_profile", "X did not say who signed in");
  }
  // A name from X: shown as text, never used for anything else.
  return { ...tokens, xUserId: me.id, username: me.username, name: (typeof me.name === "string" ? me.name : "").trim().slice(0, 120) || `@${me.username}` };
}

/** A new access token from the stored refresh token. Throws XAuthError when X no longer accepts it. */
export const refreshTokens = (cfg: XOAuthConfig, refreshToken: string, now = new Date()) => token(cfg, { grant_type: "refresh_token", refresh_token: refreshToken }, now);
