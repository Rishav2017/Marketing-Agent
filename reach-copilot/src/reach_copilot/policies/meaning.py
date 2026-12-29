"""What a confirmed policy means for a reply, a publisher's account and the next review."""

import enum
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from reach_copilot.policies.policy import (
    AiContent,
    ConfirmedPolicy,
    DisclosureRule,
    LinkRule,
    Minimum,
    MinimumStatus,
    Outcome,
)

DEFAULT_RECHECK_PERIOD = timedelta(days=90)


class ReplyMode(enum.StrEnum):
    NOT_CONFIRMED = "not_confirmed"  # no draft until an Admin confirms a policy
    SKIP = "skip"  # do not reply here
    HUMAN_WRITTEN_ONLY = "human_written_only"  # show the research panel, generate no draft
    DRAFT = "draft"


@dataclass(frozen=True)
class ReplyTerms:
    """What a reply in one thread may do.

    A link to the product or company counts as mentioning it. These terms come only from the
    subreddit's policy: a mention also needs the publisher's disclosure statement (section 9)
    and room under the daily limit (section 16).
    """

    mode: ReplyMode
    may_mention_product: bool
    links_allowed: bool
    always_disclose: bool
    # The product may be mentioned in this subreddit, but only in the promotional thread.
    mention_needs_promotional_thread: bool
    promotional_thread: str | None
    reason: str

    @property
    def may_generate_draft(self) -> bool:
        return self.mode is ReplyMode.DRAFT

    @property
    def human_written_only(self) -> bool:
        return self.mode is ReplyMode.HUMAN_WRITTEN_ONLY

    def disclosure_required(self, *, mentions_product_or_employer: bool) -> bool:
        """A mention always needs disclosure, whatever the subreddit says."""
        return mentions_product_or_employer or self.always_disclose


def reply_terms(confirmed: ConfirmedPolicy | None, *, in_promotional_thread: bool) -> ReplyTerms:
    """Say what a reply may do. `in_promotional_thread` is about the thread being answered."""
    if confirmed is None:
        return _no_reply(
            ReplyMode.NOT_CONFIRMED, "An Admin has not confirmed this subreddit's policy yet."
        )
    policy = confirmed.policy
    outcome = policy.outcome.value
    if outcome is Outcome.SKIP:
        return _no_reply(ReplyMode.SKIP, "The policy for this subreddit is to skip it.")

    if policy.ai_content.value is AiContent.ALLOWED:
        mode, reason = ReplyMode.DRAFT, "AI-written drafts are allowed here."
    elif policy.ai_content.value is AiContent.BANNED:
        mode = ReplyMode.HUMAN_WRITTEN_ONLY
        reason = "This subreddit bans AI-written content, so a person must write the reply."
    else:
        # A draft would treat silence as permission, and a wrong guess can get the
        # publisher's account banned. An Admin can settle it with a note.
        mode = ReplyMode.HUMAN_WRITTEN_ONLY
        reason = "It is unclear whether AI-written content is allowed, so a person must write."

    needs_thread = outcome is Outcome.PROMOTIONAL_THREAD_REQUIRED
    return ReplyTerms(
        mode=mode,
        may_mention_product=outcome is Outcome.MENTION_ALLOWED
        or (needs_thread and in_promotional_thread),
        links_allowed=policy.links.value is LinkRule.ALLOWED,
        always_disclose=policy.disclosure.value
        in (DisclosureRule.REQUIRED, DisclosureRule.UNCLEAR),
        mention_needs_promotional_thread=needs_thread,
        promotional_thread=policy.promotional_thread.text if policy.promotional_thread else None,
        reason=reason,
    )


def _no_reply(mode: ReplyMode, reason: str) -> ReplyTerms:
    return ReplyTerms(
        mode=mode,
        may_mention_product=False,
        links_allowed=False,
        always_disclose=True,
        mention_needs_promotional_thread=False,
        promotional_thread=None,
        reason=reason,
    )


def recheck_due(
    last_reviewed_at: datetime, now: datetime, period: timedelta = DEFAULT_RECHECK_PERIOD
) -> bool:
    """Whether to prompt for a new review. The confirmed policy stays in force meanwhile.

    A review date in the future is a mistake, so it is due as well.
    """
    if last_reviewed_at.tzinfo is None or now.tzinfo is None:
        raise ValueError("Dates must include a time zone")
    if period <= timedelta(0):
        raise ValueError("The period must be longer than zero")
    return not timedelta(0) <= now - last_reviewed_at < period


class MinimumCheck(enum.StrEnum):
    MET = "met"  # also when the rules state no minimum
    NOT_MET = "not_met"
    UNKNOWN = "unknown"  # the minimum is unclear or the publisher has not entered a value


@dataclass(frozen=True)
class PublisherAccount:
    """What a publisher typed in about their own account. We cannot check it."""

    age_days: int | None
    karma: int | None
    entered_on: date

    def age_on(self, day: date) -> int | None:
        """In days. An account's age grows after it was entered."""
        if self.age_days is None:
            return None
        return self.age_days + max(0, (day - self.entered_on).days)


@dataclass(frozen=True)
class AccountCheck:
    account_age: MinimumCheck
    karma: MinimumCheck

    @property
    def meets_minimums(self) -> bool:
        return self.account_age is self.karma is MinimumCheck.MET


def check_account(
    confirmed: ConfirmedPolicy, account: PublisherAccount, *, today: date
) -> AccountCheck:
    """Compare an account with the subreddit's minimums."""
    return AccountCheck(
        account_age=_check_minimum(confirmed.policy.min_account_age_days, account.age_on(today)),
        karma=_check_minimum(confirmed.policy.min_karma, account.karma),
    )


def _check_minimum(minimum: Minimum, value: int | None) -> MinimumCheck:
    if minimum.status is MinimumStatus.NOT_STATED:
        return MinimumCheck.MET
    if minimum.value is None or value is None:
        return MinimumCheck.UNKNOWN
    return MinimumCheck.MET if value >= minimum.value else MinimumCheck.NOT_MET
