/**
 * Recognising Reddit links. Ported from Reach Copilot's Reddit adapter
 * (reach_copilot/platforms/reddit.py). Nothing here contacts Reddit.
 */

const REDDIT_HOSTS = new Set([
  "reddit.com",
  "www.reddit.com",
  "old.reddit.com",
  "new.reddit.com",
  "np.reddit.com",
  "m.reddit.com",
]);
// Translated pages, such as de.reddit.com or pt-br.reddit.com.
const LANGUAGE_HOST = /^[a-z]{2}(?:-[a-z]{2})?\.reddit\.com$/;
const SHORT_LINK_HOSTS = new Set(["redd.it", "www.redd.it"]);

const COMMUNITY_NAME = /^[a-z0-9][a-z0-9_]{1,20}$/;
// Feeds that mix many communities, so they have no posts of their own.
const MIXED_FEEDS = new Set(["all", "popular"]);

const MAX_URL_LENGTH = 2048;
const UNSAFE_CHARACTERS = /[\s\x00-\x1f\x7f\\]/;

// A post can also sit on a user's profile, written as /user/<name>, /u/<name> or /r/u_<name>.
const COMMUNITY = "/(?:r/u_[a-z0-9_-]{3,20}|(?:u|user)/[a-z0-9_-]{3,20}|r/(?<subreddit>[a-z0-9][a-z0-9_]{1,20}))";
const ID = "[a-z0-9]{1,10}";
const THREAD_PATH = new RegExp(`^(?:${COMMUNITY})?/comments/(?<post>${ID})(?:/[^/]*(?:/(?<comment>${ID}))?)?/?$`, "i");
const GALLERY_PATH = new RegExp(`^/gallery/(?<post>${ID})/?$`, "i");
const SHORT_LINK_PATH = new RegExp(`^/(?<post>${ID})/?$`, "i");

export type ThreadLink = {
  externalId: string;
  /** Reddit accepts this form without a subreddit, so every link to a thread gives the same one. */
  url: string;
  subreddit: string | null;
  /** Set when the link leads to one comment in the thread. */
  commentId: string | null;
};

/** The thread a link leads to, or null if it is not a link to a Reddit thread. */
export function parseThreadLink(raw: string): ThreadLink | null {
  const url = raw.trim();
  if (url.length > MAX_URL_LENGTH || UNSAFE_CHARACTERS.test(url) || !URL.canParse(url)) return null;
  const parts = new URL(url);
  if (parts.protocol !== "http:" && parts.protocol !== "https:") return null;
  // A user name, password or port is never part of a real Reddit link.
  if (parts.username || parts.password || parts.port) return null;

  const host = parts.hostname.toLowerCase();
  let match: RegExpExecArray | null;
  if (SHORT_LINK_HOSTS.has(host)) match = SHORT_LINK_PATH.exec(parts.pathname);
  else if (REDDIT_HOSTS.has(host) || LANGUAGE_HOST.test(host)) {
    match = THREAD_PATH.exec(parts.pathname) ?? GALLERY_PATH.exec(parts.pathname);
  } else return null;
  if (!match?.groups) return null;

  const externalId = match.groups.post.toLowerCase();
  return {
    externalId,
    url: `https://www.reddit.com/comments/${externalId}/`,
    // Reddit ignores case in community names.
    subreddit: match.groups.subreddit?.toLowerCase() ?? null,
    commentId: match.groups.comment?.toLowerCase() ?? null,
  };
}

/** "r/SmallBusiness", "smallbusiness" or a link into it -> "smallbusiness". Null if it names no subreddit. */
export function parseSubreddit(raw: string): string | null {
  let name = raw.trim().toLowerCase();
  if (name.length > MAX_URL_LENGTH) return null;
  const [host, ...rest] = name.replace(/^https?:\/\//, "").split("/");
  if (rest.length && (REDDIT_HOSTS.has(host) || LANGUAGE_HOST.test(host))) {
    // A link can lead to any page inside the subreddit.
    const parts = rest.join("/").split(/[/?#]/);
    name = parts[0] === "r" && parts.length > 1 ? parts[1] : "";
  } else {
    name = name.replace(/^\/?r\//, "").replace(/\/$/, "");
  }
  // Names starting with u_ are people's profiles.
  if (!COMMUNITY_NAME.test(name) || name.startsWith("u_") || MIXED_FEEDS.has(name)) return null;
  return name;
}
