import { FACEBOOK } from "@/src/facebook/channel";
import { socialInput, socialPostsCapability } from "@/src/social/capability";

export const FacebookInput = socialInput(FACEBOOK);

export const facebookPosts = socialPostsCapability({
  channel: FACEBOOK,
  id: "facebook-posts",
  summary: "Drafts posts for the organisation's Facebook Page from its product profile and published articles, for a person to edit, approve and post. Posts nothing.",
  path: "/facebook",
  dailyDrafts: (deps) => deps.facebookDailyDrafts,
});
