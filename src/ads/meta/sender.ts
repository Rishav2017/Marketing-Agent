import { getDeps } from "../../deps";
import { createMetaAdsApi, createPracticeMetaAdsApi } from "../../tools/meta-ads";
import { metaAdsSettings, type MetaAdsSettings } from "./oauth";
import type { MetaSendCtx } from "./send";

/** What checking and creating need, or null when Meta ads are not set up. In practice mode the real client is never built, so nothing can reach Meta. */
export function metaSender(): { ctx: MetaSendCtx; settings: MetaAdsSettings } | null {
  const settings = metaAdsSettings();
  if (!settings) return null;
  const api = settings.practice ? createPracticeMetaAdsApi() : createMetaAdsApi(settings.oauth.version);
  return { settings, ctx: { db: getDeps().db, api, encryptionKey: settings.encryptionKey, dailySends: settings.dailySends, practice: settings.practice } };
}
