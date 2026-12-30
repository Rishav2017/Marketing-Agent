import { env } from "../env";

export const LINKEDIN_CALLBACK_PATH = "/connect/linkedin/callback";
export const LINKEDIN_STATE_COOKIE = "markie_linkedin_state";
/** Who the member is (openid, profile) and permission to post as them. Nothing is read from their account. */
export const LINKEDIN_SCOPES = ["openid", "profile", "w_member_social"];
const POST_SCOPE = "w_member_social";

export type LinkedInOAuthConfig = { clientId: string; clientSecret: string; redirectUri: string; fetch?: typeof fetch };
export type LinkedInSettings = {
  oauth: LinkedInOAuthConfig;
  encryptionKey: string;
  dailyPosts: number;
  /** Connecting and posting are simulated; nothing reaches LinkedIn. */
  practice: boolean;
};

/** The member id a practice connection carries. Never a real LinkedIn id. */
export const PRACTICE_MEMBER = "practice";
export const PRACTICE_NAME = "Practice account";

/** Practice mode is for a developer's machine: it is never on in production. */
export const practiceAllowed = (flag: string, nodeEnv: string | undefined) => flag === "true" && nodeEnv !== "production";

/** LinkedIn settings from env, or null when direct posting is not set up. */
export function linkedinSettings(): LinkedInSettings | null {
  const e = env();
  if (!e.MARKIE_ENCRYPTION_KEY) return null;
  const redirectUri = new URL(LINKEDIN_CALLBACK_PATH, e.MARKIE_APP_URL).toString();
  if (practiceAllowed(e.MARKIE_LINKEDIN_PRACTICE, process.env.NODE_ENV)) {
    return {
      encryptionKey: e.MARKIE_ENCRYPTION_KEY,
      dailyPosts: e.MARKIE_LINKEDIN_DAILY_POSTS,
      practice: true,
      oauth: { clientId: "", clientSecret: "", redirectUri },
    };
  }
  if (!e.LINKEDIN_CLIENT_ID || !e.LINKEDIN_CLIENT_SECRET) return null;
  return {
    encryptionKey: e.MARKIE_ENCRYPTION_KEY,
    dailyPosts: e.MARKIE_LINKEDIN_DAILY_POSTS,
    practice: false,
    oauth: {
      clientId: e.LINKEDIN_CLIENT_ID,
      clientSecret: e.LINKEDIN_CLIENT_SECRET,
      redirectUri: new URL(LINKEDIN_CALLBACK_PATH, e.MARKIE_APP_URL).toString(),
    },
  };
}

export function authUrl(cfg: LinkedInOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    state,
    scope: LINKEDIN_SCOPES.join(" "),
  });
  return `https://www.linkedin.com/oauth/v2/authorization?${params}`;
}

export class LinkedInAuthError extends Error {
  constructor(
    public code: string,
    description = "",
  ) {
    super(`LinkedIn sign-in failed (${code})${description ? `: ${description}` : ""}`);
  }
}

export type LinkedInGrant = { accessToken: string; expiresAt: Date; scopes: string[]; memberSub: string; memberName: string };

/** Swap the one-time code from the callback for an access token, and ask LinkedIn who the member is. */
export async function exchangeCode(cfg: LinkedInOAuthConfig, code: string, now = new Date()): Promise<LinkedInGrant> {
  const doFetch = cfg.fetch ?? fetch;
  const res = await doFetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const t = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
  // LinkedIn's error text is safe to show; never include the request body (it holds secrets).
  if (!res.ok || t.error || !t.access_token) throw new LinkedInAuthError(t.error ?? `http_${res.status}`, t.error_description);

  // LinkedIn writes scopes with spaces in one place and commas in another.
  const scopes = (t.scope ?? "").split(/[\s,]+/).filter(Boolean);
  if (!scopes.includes(POST_SCOPE)) throw new LinkedInAuthError("missing_scopes", "permission to post was not given");

  const who = await doFetch("https://api.linkedin.com/v2/userinfo", {
    headers: { authorization: `Bearer ${t.access_token}` },
    signal: AbortSignal.timeout(30_000),
  });
  const profile = (await who.json().catch(() => ({}))) as { sub?: unknown; name?: unknown };
  if (!who.ok || typeof profile.sub !== "string" || !/^[\w-]{1,100}$/.test(profile.sub)) {
    throw new LinkedInAuthError("no_profile", "LinkedIn did not say who signed in");
  }
  const seconds = typeof t.expires_in === "number" && t.expires_in > 0 ? t.expires_in : 0;
  if (!seconds) throw new LinkedInAuthError("no_expiry");
  return {
    accessToken: t.access_token,
    expiresAt: new Date(now.getTime() + seconds * 1000),
    scopes,
    memberSub: profile.sub,
    // A name from LinkedIn: shown as text, never used for anything else.
    memberName: (typeof profile.name === "string" ? profile.name : "").trim().slice(0, 120) || "your LinkedIn account",
  };
}
