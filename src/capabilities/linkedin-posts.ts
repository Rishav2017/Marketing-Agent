import { LINKEDIN } from "@/src/linkedin/channel";
import { socialInput, socialPostsCapability } from "@/src/social/capability";

export { DraftLimitReached, NoProductProfile } from "@/src/social/capability";
export const LinkedInInput = socialInput(LINKEDIN);

export const linkedinPosts = socialPostsCapability({
  channel: LINKEDIN,
  id: "linkedin-posts",
  summary: "Drafts LinkedIn posts from the organisation's product profile and published articles, for a person to edit, approve and post. Posts nothing.",
  path: "/linkedin",
  dailyDrafts: (deps) => deps.linkedinDailyDrafts,
});
