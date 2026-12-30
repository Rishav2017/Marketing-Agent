import { env } from "../env";
import { practiceAllowed } from "../linkedin/oauth";

export const FACEBOOK_CALLBACK_PATH = "/connect/facebook/callback";
export const FACEBOOK_STATE_COOKIE = "markie_facebook_state";
/** To list the Pages a person manages and to publish posts on the one they choose. Nothing is read from their profile. */
export const FACEBOOK_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"];

export type FacebookOAuthConfig = { appId: string; appSecret: string; redirectUri: string; version: string; fetch?: typeof fetch };
export type FacebookSettings = {
  oauth: FacebookOAuthConfig;
  encryptionKey: string;
  dailyPosts: number;
  /** Connecting and posting are simulated; nothing reaches Facebook. */
  practice: boolean;
};

/** The Page id a practice connection carries. Never a real Facebook id (those are digits). */
export const PRACTICE_PAGE = "practice";
export const PRACTICE_PAGE_NAME = "Practice Page";

/** Facebook settings from env, or null when direct posting is not set up. */
export function facebookSettings(): FacebookSettings | null {
  const e = env();
  if (!e.MARKIE_ENCRYPTION_KEY) return null;
  const base = {
    encryptionKey: e.MARKIE_ENCRYPTION_KEY,
    dailyPosts: e.MARKIE_FACEBOOK_DAILY_POSTS,
    redirectUri: new URL(FACEBOOK_CALLBACK_PATH, e.MARKIE_APP_URL).toString(),
    version: e.FACEBOOK_GRAPH_VERSION,
  };
  const settings = (practice: boolean, appId: string, appSecret: string): FacebookSettings => ({
    encryptionKey: base.encryptionKey,
    dailyPosts: base.dailyPosts,
    practice,
    oauth: { appId, appSecret, redirectUri: base.redirectUri, version: base.version },
  });
  if (practiceAllowed(e.MARKIE_FACEBOOK_PRACTICE, process.env.NODE_ENV)) return settings(true, "", "");
  if (!e.FACEBOOK_APP_ID || !e.FACEBOOK_APP_SECRET) return null;
  return settings(false, e.FACEBOOK_APP_ID, e.FACEBOOK_APP_SECRET);
}

export function authUrl(cfg: FacebookOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: cfg.redirectUri,
    state,
    response_type: "code",
    scope: FACEBOOK_SCOPES.join(","),
  });
  return `https://www.facebook.com/${cfg.version}/dialog/oauth?${params}`;
}

export class FacebookAuthError extends Error {
  constructor(
    public code: string,
    description = "",
  ) {
    super(`Facebook sign-in failed (${code})${description ? `: ${description}` : ""}`);
  }
}

type GraphError = { error?: { message?: unknown; code?: unknown } };
const graph = (cfg: FacebookOAuthConfig, path: string, params: Record<string, string>) => `https://graph.facebook.com/${cfg.version}/${path}?${new URLSearchParams(params)}`;

/** One GET to Facebook. The address holds secrets, so it is never logged or put in an error. */
async function get<T>(cfg: FacebookOAuthConfig, path: string, params: Record<string, string>, failure: string): Promise<T> {
  let res: Response;
  try {
    res = await (cfg.fetch ?? fetch)(graph(cfg, path, params), { signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new FacebookAuthError(failure, "Facebook did not answer");
  }
  const body = (await res.json().catch(() => ({}))) as T & GraphError;
  if (!res.ok || body.error) {
    // Facebook's own message is safe to show. It never contains the secret or a token.
    throw new FacebookAuthError(failure, typeof body.error?.message === "string" ? body.error.message.slice(0, 200) : `http_${res.status}`);
  }
  return body;
}

/**
 * Swap the one-time code from the callback for the person's token, then for the longer-lived
 * kind: a Page token made from a long-lived token does not run out on a schedule.
 */
export async function exchangeCode(cfg: FacebookOAuthConfig, code: string): Promise<{ userToken: string }> {
  const short = await get<{ access_token?: string }>(
    cfg,
    "oauth/access_token",
    { client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: cfg.redirectUri, code },
    "exchange_failed",
  );
  if (!short.access_token) throw new FacebookAuthError("exchange_failed");
  const long = await get<{ access_token?: string }>(
    cfg,
    "oauth/access_token",
    { grant_type: "fb_exchange_token", client_id: cfg.appId, client_secret: cfg.appSecret, fb_exchange_token: short.access_token },
    "exchange_failed",
  );
  if (!long.access_token) throw new FacebookAuthError("exchange_failed");
  return { userToken: long.access_token };
}

export type FacebookPage = { id: string; name: string; token: string };

/** The Pages this person may publish on. Names come from Facebook: shown as text, never used for anything else. */
export async function listPages(cfg: FacebookOAuthConfig, userToken: string): Promise<FacebookPage[]> {
  const body = await get<{ data?: unknown }>(cfg, "me/accounts", { fields: "id,name,access_token,tasks", limit: "100", access_token: userToken }, "no_pages");
  const pages: FacebookPage[] = [];
  for (const raw of Array.isArray(body.data) ? body.data : []) {
    const p = raw as { id?: unknown; name?: unknown; access_token?: unknown; tasks?: unknown };
    if (typeof p.id !== "string" || !/^\d{1,30}$/.test(p.id) || typeof p.access_token !== "string" || !p.access_token) continue;
    // Someone who cannot create content on a Page cannot post to it.
    if (Array.isArray(p.tasks) && !p.tasks.includes("CREATE_CONTENT")) continue;
    pages.push({ id: p.id, name: (typeof p.name === "string" ? p.name : "").trim().slice(0, 120) || "your Facebook Page", token: p.access_token });
  }
  return pages;
}
