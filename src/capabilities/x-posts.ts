import { socialInput, socialPostsCapability } from "@/src/social/capability";
import { X } from "@/src/x/channel";

export const XInput = socialInput(X);

export const xPosts = socialPostsCapability({
  channel: X,
  id: "x-posts",
  summary: "Drafts posts for X (Twitter) from the organisation's product profile and published articles, for a person to edit, approve and post. Posts nothing.",
  path: "/x",
  dailyDrafts: (deps) => deps.xDailyDrafts,
});
