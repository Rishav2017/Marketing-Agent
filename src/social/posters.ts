import { getDeps } from "../deps";
import { createFacebookApi, createPracticeFacebookApi } from "../tools/facebook";
import { facebookSettings } from "../facebook/oauth";
import * as facebook from "../facebook/publish";
import { createLinkedInApi, createPracticeLinkedInApi } from "../tools/linkedin";
import { linkedinSettings } from "../linkedin/oauth";
import * as linkedin from "../linkedin/publish";
import { createPracticeXApi, createXApi } from "../tools/x";
import { refreshTokens, xSettings } from "../x/oauth";
import * as x from "../x/publish";
import type { Channel, ChannelId } from "./channel";
import { CHANNELS } from "./channels";
import { isSimulation, type PublishOutcome } from "./publish";
import type { ReconcileOutcome } from "./reconcile";

type Who = { orgId: string; userId: string; email: string };

/** What the app needs to know about a network beyond its Channel: where it lives and how its account is used. */
export type Poster = {
  channel: Channel;
  capabilityId: string;
  path: string;
  /** Posts one approved post. In practice mode the real client is never built, so nothing can reach the network. */
  publish(who: Who, postId: string, simulate: unknown): Promise<PublishOutcome | "not-configured">;
  disconnect(who: Who): Promise<void>;
  /** Looks on the network for a post whose outcome is not known. Read-only. Only networks taken live have it. */
  reconcile?(orgId: string, postId: string): Promise<ReconcileOutcome | "not-configured">;
  /** When the network says this person's posting may resume, if it is being held. */
  limitedUntil?(who: Who): Promise<Date | null>;
};

export const POSTERS: Record<ChannelId, Poster> = {
  linkedin: {
    channel: CHANNELS.linkedin,
    capabilityId: "linkedin-posts",
    path: "/linkedin",
    async publish(who, postId, simulate) {
      const settings = linkedinSettings();
      if (!settings) return "not-configured";
      const api = settings.practice ? createPracticeLinkedInApi(isSimulation(simulate) ? simulate : "success") : createLinkedInApi();
      return linkedin.publishPost({ db: getDeps().db, api, encryptionKey: settings.encryptionKey, dailyPosts: settings.dailyPosts, practice: settings.practice }, who, postId);
    },
    async disconnect(who) {
      await getDeps().db.withOrg(who.orgId, (tx) => linkedin.removeConnection(tx, who.userId));
    },
  },
  facebook: {
    channel: CHANNELS.facebook,
    capabilityId: "facebook-posts",
    path: "/facebook",
    async publish(who, postId, simulate) {
      const settings = facebookSettings();
      if (!settings) return "not-configured";
      const api = settings.practice ? createPracticeFacebookApi(isSimulation(simulate) ? simulate : "success") : createFacebookApi(settings.oauth.version);
      return facebook.publishPost({ db: getDeps().db, api, encryptionKey: settings.encryptionKey, dailyPosts: settings.dailyPosts, practice: settings.practice }, who, postId);
    },
    async disconnect(who) {
      await getDeps().db.withOrg(who.orgId, (tx) => facebook.removeConnection(tx));
    },
  },
  x: {
    channel: CHANNELS.x,
    capabilityId: "x-posts",
    path: "/x",
    async publish(who, postId, simulate) {
      const settings = xSettings();
      if (!settings) return "not-configured";
      const api = settings.practice ? createPracticeXApi(isSimulation(simulate) ? simulate : "success") : createXApi();
      return x.publishPost(
        { db: getDeps().db, api, encryptionKey: settings.encryptionKey, dailyPosts: settings.dailyPosts, practice: settings.practice, refresh: (token, now) => refreshTokens(settings.oauth, token, now) },
        who,
        postId,
      );
    },
    async disconnect(who) {
      await getDeps().db.withOrg(who.orgId, (tx) => x.removeConnection(tx, who.userId));
    },
    async reconcile(orgId, postId) {
      const settings = xSettings();
      if (!settings) return "not-configured";
      // In practice mode nothing was sent, so there is nothing to look for (and nothing is asked of X).
      const api = settings.practice ? createPracticeXApi() : createXApi();
      return x.reconcileXPost({ db: getDeps().db, api, encryptionKey: settings.encryptionKey, refresh: (token, now) => refreshTokens(settings.oauth, token, now) }, orgId, postId);
    },
    async limitedUntil(who) {
      return getDeps().db.withOrg(who.orgId, (tx) => x.limitedUntil(tx, who.userId));
    },
  },
};
