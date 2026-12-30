import { env } from "../../env";
import type { FacebookOAuthConfig } from "../../facebook/oauth";
import { practiceAllowed } from "../../linkedin/oauth";

export const META_ADS_CALLBACK_PATH = "/connect/meta-ads/callback";
export const META_ADS_STATE_COOKIE = "markie_meta_ads_state";
/**
 * `ads_management` to create campaigns in the ad account; Meta lists `pages_show_list` and
 * `pages_read_engagement` as what it depends on (Permissions reference), and the Page list is
 * how the person picks the Page the ads run as. `ads_read` is what the Insights API names for
 * reading results.
 */
export const META_ADS_SCOPES = ["ads_management", "ads_read", "pages_show_list", "pages_read_engagement"];

export type MetaAdsSettings = {
  /** The same Meta app as Facebook posting, with its own return address. */
  oauth: FacebookOAuthConfig;
  encryptionKey: string;
  dailySends: number;
  /** Connecting, checking and creating are simulated; nothing reaches Meta. */
  practice: boolean;
};

/** Meta ads settings from env, or null when creating campaigns in Meta is not set up. */
export function metaAdsSettings(): MetaAdsSettings | null {
  const e = env();
  if (!e.MARKIE_ENCRYPTION_KEY) return null;
  const settings = (practice: boolean, appId: string, appSecret: string): MetaAdsSettings => ({
    oauth: { appId, appSecret, redirectUri: new URL(META_ADS_CALLBACK_PATH, e.MARKIE_APP_URL).toString(), version: e.FACEBOOK_GRAPH_VERSION },
    encryptionKey: e.MARKIE_ENCRYPTION_KEY!,
    dailySends: e.MARKIE_ADS_DAILY_SENDS,
    practice,
  });
  if (practiceAllowed(e.MARKIE_META_ADS_PRACTICE, process.env.NODE_ENV)) return settings(true, "", "");
  if (!e.FACEBOOK_APP_ID || !e.FACEBOOK_APP_SECRET) return null;
  return settings(false, e.FACEBOOK_APP_ID, e.FACEBOOK_APP_SECRET);
}

export function authUrl(cfg: FacebookOAuthConfig, state: string): string {
  const params = new URLSearchParams({ client_id: cfg.appId, redirect_uri: cfg.redirectUri, state, response_type: "code", scope: META_ADS_SCOPES.join(",") });
  return `https://www.facebook.com/${cfg.version}/dialog/oauth?${params}`;
}
