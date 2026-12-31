import { getDeps } from "../../deps";
import { createGoogleAdsApi, createPracticeGoogleAdsApi } from "../../tools/google-ads";
import { googleAdsSettings, type GoogleAdsSettings } from "./oauth";
import type { SendCtx } from "./send";

/** What checking and sending need, or null when Google Ads is not set up. In practice mode the real client is never built, so nothing can reach Google. */
export function adsSender(): { ctx: SendCtx; settings: GoogleAdsSettings } | null {
  const settings = googleAdsSettings();
  if (!settings) return null;
  const api = settings.practice ? createPracticeGoogleAdsApi() : createGoogleAdsApi(settings.oauth, settings.version);
  return { settings, ctx: { db: getDeps().db, api, encryptionKey: settings.encryptionKey, dailySends: settings.dailySends, practice: settings.practice } };
}
