"""What every platform adapter provides."""

import enum
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from reach_copilot.policies.meaning import PublisherAccount, ReplyTerms
from reach_copilot.policies.policy import ConfirmedPolicy


class Platform(enum.StrEnum):
    REDDIT = "reddit"


class PublishedStatus(enum.StrEnum):
    """What a person last saw on the platform. We never look ourselves."""

    LIVE = "live"
    REMOVED = "removed"
    LOCKED = "locked"
    DELETED = "deleted"
    # Nobody has looked yet, or they could not tell.
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class DraftLimits:
    min_words: int
    max_words: int
    max_product_mentions: int
    # At most MAX_CHARACTERS in replies/checks, which is all we take in.
    max_characters: int
    plain_text_only: bool


@dataclass(frozen=True)
class ThreadIdentity:
    """Two identities are equal when platform and external id match."""

    platform: Platform
    external_id: str
    canonical_url: str
    # None when the link does not name a community, or names only a person's profile.
    # We do not keep the usernames of thread authors.
    community: str | None = field(compare=False)


@dataclass(frozen=True)
class ThreadLink:
    thread: ThreadIdentity
    # Set when the link pointed at one comment inside the thread.
    comment_id: str | None = None


@dataclass(frozen=True)
class CommentLink:
    thread: ThreadIdentity
    comment_id: str
    canonical_url: str


class LinkProblemReason(enum.StrEnum):
    MALFORMED = "malformed"
    WRONG_SITE = "wrong_site"
    SHARE_LINK = "share_link"
    NOT_A_THREAD = "not_a_thread"
    NOT_A_COMMENT = "not_a_comment"
    NOT_A_COMMUNITY = "not_a_community"


@dataclass(frozen=True)
class LinkProblem:
    """Why a link could not be used. The message can be shown to the user."""

    reason: LinkProblemReason
    message: str


class WarningCode(enum.StrEnum):
    ACCOUNT_NOT_ENTERED = "account_not_entered"
    ACCOUNT_OUTDATED = "account_outdated"
    ACCOUNT_TOO_NEW = "account_too_new"
    LOW_KARMA = "low_karma"
    BELOW_COMMUNITY_AGE = "below_community_age"
    BELOW_COMMUNITY_KARMA = "below_community_karma"
    COMMUNITY_MINIMUM_UNCLEAR = "community_minimum_unclear"
    TOO_MUCH_PROMOTION = "too_much_promotion"
    POSTING_TOO_FAST = "posting_too_fast"


@dataclass(frozen=True)
class AccountWarning:
    """The message can be shown to the publisher."""

    code: WarningCode
    message: str


class PlatformAdapter(Protocol):
    """What differs between platforms. Adapters are pure code: no network, no database.

    The steps of a reply, and what answers them:

    - discover: `search_queries`, `community_queries`, `is_community_query`, `parse_community`,
      `parse_thread_link`
    - receive content and normalize: `clean_paste`, `without_usernames`
    - analyze: the same for every platform, in scoring/ and replies/research.py
    - draft: `writing_rules`, `draft_limits`
    - check policy: `reply_terms`, `account_warnings`
    - request approval: the same for every platform, in replies/workflow.py. A person approves
      every reply and posts it themselves, so no adapter may change or skip this.
    - track: `parse_comment_link`, `reply_statuses`, `has_upvotes`

    An adapter answers for its own platform only: never fall back on Reddit's answers.
    """

    platform: Platform
    draft_limits: DraftLimits
    # Lines for the AI's list of instructions on the length and form of a draft. Drafts never hold
    # links on any platform, so they must say that.
    writing_rules: str
    # The statuses a person can record for a published reply.
    reply_statuses: frozenset[PublishedStatus]
    has_upvotes: bool

    def search_queries(self, keywords: Iterable[str], competitors: Iterable[str]) -> list[str]:
        """Buyer searches, without repeats and in a stable order.

        Ranking and fresh scans run the same searches. A fresh scan also asks the
        search provider for results from the past day or week only.
        """
        ...

    def community_queries(
        self, communities: Iterable[str], keywords: Iterable[str]
    ) -> dict[str, str]:
        """One search for each community, limited to it, for the first few of the keywords.

        Empty without a usable keyword. A place in its results is no Google ranking.
        """
        ...

    def is_community_query(self, query: str) -> bool:
        """Whether a search looks inside one community only."""
        ...

    def parse_community(self, text: str) -> str | LinkProblem:
        """The community's plain name in one spelling, from a name or a link to it."""
        ...

    def parse_thread_link(self, url: str) -> ThreadLink | LinkProblem:
        """Identify a thread from a link to it, or to a comment inside it."""
        ...

    def parse_comment_link(self, url: str) -> CommentLink | LinkProblem:
        """Identify a posted reply from its permalink."""
        ...

    def clean_paste(self, post: str, comments: str) -> tuple[str, str]:
        """Both pasted texts without people's names and page controls. Either can come back empty.

        A line "[user]" is left where another person starts to speak.
        """
        ...

    def without_usernames(self, line: str) -> str:
        """A title, snippet or sentence with "[user]" in place of every username."""
        ...

    def reply_terms(
        self, policy: ConfirmedPolicy | None, *, in_promotional_thread: bool
    ) -> ReplyTerms:
        """What a reply may do under the community's policy. None: nobody confirmed one.

        So this also decides whether a policy must be confirmed before anything is drafted.
        """
        ...

    def account_warnings(
        self, account: PublisherAccount | None, policy: ConfirmedPolicy | None, now: datetime
    ) -> list[AccountWarning]:
        """What may get this account's reply removed. None: the person entered nothing."""
        ...
