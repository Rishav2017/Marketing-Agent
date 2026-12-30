"""The Reddit adapter. Never contacts Reddit."""

import re
from collections.abc import Iterable
from datetime import datetime
from urllib.parse import urlsplit

from reach_copilot.platforms import reddit_account, reddit_text
from reach_copilot.platforms.base import (
    AccountWarning,
    CommentLink,
    DraftLimits,
    LinkProblem,
    LinkProblemReason,
    Platform,
    PublishedStatus,
    ThreadIdentity,
    ThreadLink,
)
from reach_copilot.policies.meaning import PublisherAccount, ReplyTerms, reply_terms
from reach_copilot.policies.policy import ConfirmedPolicy

KEYWORD_PATTERNS = ("best {} reddit",)
COMPETITOR_PATTERNS = ("{} alternative reddit", "{} vs", "switched from {}")

COMMUNITY_SEARCH = "site:reddit.com/r/"
# One search joins a few keywords, so more keywords never mean more searches. Google ignores
# words after the 32nd, and the search service takes 500 characters.
MAX_JOINED_KEYWORDS = 8
MAX_JOINED_WORDS = 31
MAX_JOINED_LENGTH = 450  # Leaves room for the longest name.

REDDIT_HOSTS = {
    "reddit.com",
    "www.reddit.com",
    "old.reddit.com",
    "new.reddit.com",
    "np.reddit.com",
    "m.reddit.com",
}
# Translated pages, such as de.reddit.com or pt-br.reddit.com.
LANGUAGE_HOST = re.compile(r"[a-z]{2}(?:-[a-z]{2})?\.reddit\.com")
SHORT_LINK_HOSTS = {"redd.it", "www.redd.it"}

COMMUNITY_NAME = re.compile(r"[a-z0-9][a-z0-9_]{1,20}")
# Feeds that mix many communities, so they have no rules or posts of their own.
MIXED_FEEDS = {"all", "popular"}

MAX_URL_LENGTH = 2048
UNSAFE_CHARACTERS = re.compile(r"[\s\x00-\x1f\x7f\\]")

# A post can also sit on a user's profile, written as /user/<name>, /u/<name> or /r/u_<name>.
COMMUNITY = r"/(?:r/u_[a-z0-9_-]{3,20}|(?:u|user)/[a-z0-9_-]{3,20}"
COMMUNITY += r"|r/(?P<subreddit>[a-z0-9][a-z0-9_]{1,20}))"
ID = r"[a-z0-9]{1,10}"
PATH_FLAGS = re.ASCII | re.IGNORECASE
THREAD_PATH = re.compile(
    rf"(?:{COMMUNITY})?/comments/(?P<post>{ID})(?:/[^/]*(?:/(?P<comment>{ID}))?)?/?", PATH_FLAGS
)
GALLERY_PATH = re.compile(rf"/gallery/(?P<post>{ID})/?", PATH_FLAGS)
SHORT_LINK_PATH = re.compile(rf"/(?P<post>{ID})/?", PATH_FLAGS)
SHARE_PATH = re.compile(rf"(?:{COMMUNITY})?/s/[^/]+/?", PATH_FLAGS)

MALFORMED = LinkProblem(
    LinkProblemReason.MALFORMED,
    "This is not a valid web link. Paste the full address, starting with https://.",
)
WRONG_SITE = LinkProblem(LinkProblemReason.WRONG_SITE, "This link does not go to Reddit.")
SHARE_LINK = LinkProblem(
    LinkProblemReason.SHARE_LINK,
    "Reddit share links hide which thread they lead to. Open the link in your browser, "
    "then copy the full address from the address bar.",
)
NOT_A_THREAD = LinkProblem(
    LinkProblemReason.NOT_A_THREAD,
    "This link does not go to a Reddit thread. Open the thread and copy its address.",
)
NOT_A_COMMENT = LinkProblem(
    LinkProblemReason.NOT_A_COMMENT,
    "This link goes to a thread, not to a comment. Use the comment's own link.",
)

NOT_A_COMMUNITY = LinkProblem(
    LinkProblemReason.NOT_A_COMMUNITY,
    "Enter one subreddit, such as r/smallbusiness, or a link to it.",
)


class RedditAdapter:
    platform = Platform.REDDIT
    draft_limits = DraftLimits(
        min_words=80,
        max_words=250,
        max_product_mentions=1,
        max_characters=10_000,  # Reddit's own limit for a comment
        plain_text_only=True,
    )
    writing_rules = """\
- Between 90 and 200 words for the whole reply, in two to four short paragraphs.
- Plain text only: no Markdown, lists, headings, emoji or links, and no website names."""
    reply_statuses = frozenset(PublishedStatus)
    has_upvotes = True

    def search_queries(self, keywords: Iterable[str], competitors: Iterable[str]) -> list[str]:
        queries: dict[str, str] = {}
        for terms, patterns in (
            (keywords, KEYWORD_PATTERNS),
            (competitors, COMPETITOR_PATTERNS),
        ):
            for term in terms:
                term = " ".join(term.split())
                if not term:
                    continue
                for pattern in patterns:
                    query = pattern.format(term)
                    queries.setdefault(query.casefold(), query)
        return list(queries.values())

    def community_queries(
        self, communities: Iterable[str], keywords: Iterable[str]
    ) -> dict[str, str]:
        joined = join_keywords(keywords)
        if not joined:
            return {}
        return {name: f"{COMMUNITY_SEARCH}{name} ({joined})" for name in communities}

    def is_community_query(self, query: str) -> bool:
        return query.strip().casefold().startswith(COMMUNITY_SEARCH)

    def parse_community(self, text: str) -> str | LinkProblem:
        name = text.strip().lower()
        if len(name) > MAX_URL_LENGTH:
            return NOT_A_COMMUNITY
        host, slash, path = re.sub(r"^https?://", "", name).partition("/")
        if slash and (host in REDDIT_HOSTS or LANGUAGE_HOST.fullmatch(host)):
            # A link can lead to any page inside the subreddit.
            parts = re.split(r"[/?#]", path)
            name = parts[1] if parts[0] == "r" and len(parts) > 1 else ""
        else:
            name = re.sub(r"^/?r/", "", name).removesuffix("/")
        # Names starting with u_ are people's profiles.
        if not COMMUNITY_NAME.fullmatch(name) or name.startswith("u_") or name in MIXED_FEEDS:
            return NOT_A_COMMUNITY
        return name

    def parse_thread_link(self, url: str) -> ThreadLink | LinkProblem:
        url = url.strip()
        if len(url) > MAX_URL_LENGTH or UNSAFE_CHARACTERS.search(url):
            return MALFORMED
        try:
            parts = urlsplit(url)
        except ValueError:
            return MALFORMED
        if parts.scheme not in {"http", "https"} or not parts.netloc:
            return MALFORMED

        # Comparing the whole netloc also refuses user names, passwords and ports.
        host = parts.netloc.lower()
        if host in SHORT_LINK_HOSTS:
            match = SHORT_LINK_PATH.fullmatch(parts.path)
        elif host in REDDIT_HOSTS or LANGUAGE_HOST.fullmatch(host):
            if SHARE_PATH.fullmatch(parts.path):
                return SHARE_LINK
            match = THREAD_PATH.fullmatch(parts.path) or GALLERY_PATH.fullmatch(parts.path)
        else:
            return WRONG_SITE
        return thread_link(match) if match else NOT_A_THREAD

    def parse_comment_link(self, url: str) -> CommentLink | LinkProblem:
        link = self.parse_thread_link(url)
        if isinstance(link, LinkProblem):
            return link
        if link.comment_id is None:
            return NOT_A_COMMENT
        return CommentLink(
            thread=link.thread,
            comment_id=link.comment_id,
            canonical_url=f"{link.thread.canonical_url}_/{link.comment_id}/",
        )

    def clean_paste(self, post: str, comments: str) -> tuple[str, str]:
        return reddit_text.clean_paste(post, comments)

    def without_usernames(self, line: str) -> str:
        return reddit_text.without_usernames(line)

    def reply_terms(
        self, policy: ConfirmedPolicy | None, *, in_promotional_thread: bool
    ) -> ReplyTerms:
        return reply_terms(policy, in_promotional_thread=in_promotional_thread)

    def account_warnings(
        self, account: PublisherAccount | None, policy: ConfirmedPolicy | None, now: datetime
    ) -> list[AccountWarning]:
        return [
            *reddit_account.about_account(account, now),
            *reddit_account.about_minimums(account, policy, now),
        ]


def join_keywords(keywords: Iterable[str]) -> str:
    """Such as: crm OR "sales tool". Keywords that no longer fit are left out."""
    terms: dict[str, str] = {}
    for keyword in keywords:
        words = keyword.replace('"', " ").split()
        if not words:
            continue
        # In quotes nothing works as an operator, such as a minus sign or the word OR.
        plain = len(words) == 1 and words[0].isalnum() and words[0] not in ("OR", "AND")
        term = words[0] if plain else f'"{" ".join(words)}"'
        joined = " OR ".join([*terms.values(), term])
        if len(joined) <= MAX_JOINED_LENGTH and len(joined.split()) <= MAX_JOINED_WORDS:
            terms.setdefault(term.casefold(), term)
        if len(terms) == MAX_JOINED_KEYWORDS:
            break
    return " OR ".join(terms.values())


def thread_link(match: re.Match[str]) -> ThreadLink:
    found = match.groupdict()
    post_id = found["post"].lower()
    community = found.get("subreddit")
    comment_id = found.get("comment")
    return ThreadLink(
        thread=ThreadIdentity(
            platform=Platform.REDDIT,
            external_id=post_id,
            # Reddit accepts this form without a subreddit, so every link gives the same one.
            canonical_url=f"https://www.reddit.com/comments/{post_id}/",
            # Reddit ignores case in community names.
            community=community.lower() if community else None,
        ),
        comment_id=comment_id.lower() if comment_id else None,
    )
