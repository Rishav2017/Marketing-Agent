"""Confirming a policy: what an Admin may change by hand, and what nobody may.

An Admin may make any part stricter without giving a reason. To loosen a part they write a
note saying why. Some loosening also needs a quote from the rules: product mentions always,
and AI-written content or links when the rules seem to ban them.

Section 3 of the product brief always wins, so there is no setting that turns off disclosure or
allows a reply without a person posting it, and mentions stay impossible where the
subreddit forbids disclosure.
"""

from collections.abc import Mapping
from datetime import datetime

from reach_copilot.policies.policy import (
    AiContent,
    ConfirmedPolicy,
    DisclosureRule,
    LinkRule,
    Minimum,
    MinimumStatus,
    Outcome,
    Statement,
    Strictness,
    SubredditPolicy,
    Topic,
    topics_with_invented_quotes,
    unquoted_permissions,
)
from reach_copilot.policies.recommend import Reason, Recommendation
from reach_copilot.policies.rules_text import RulesText, Subject

# From strictest to loosest.
OUTCOMES = (
    Outcome.SKIP,
    Outcome.HELP_ONLY,
    Outcome.PROMOTIONAL_THREAD_REQUIRED,
    Outcome.MENTION_ALLOWED,
)
STRICTNESS_LEVELS = (
    Strictness.VERY_HIGH,
    Strictness.HIGH,
    Strictness.MODERATE,
    Strictness.LOW,
)
# Forbidden is strictest because it rules out product mentions. Unclear acts as required.
DISCLOSURE_LOOSENESS = {
    DisclosureRule.FORBIDDEN: 0,
    DisclosureRule.REQUIRED: 1,
    DisclosureRule.UNCLEAR: 1,
    DisclosureRule.NOT_STATED: 2,
}


class PolicyRefusedError(Exception):
    """The Admin's version cannot be confirmed. The reasons are written for the Admin."""

    def __init__(self, problems: tuple[Reason, ...]) -> None:
        super().__init__("The policy cannot be confirmed")
        self.problems = problems


def confirm_policy(
    recommendation: Recommendation,
    policy: SubredditPolicy,
    *,
    rules_text: str,
    notes: Mapping[Topic, str],
    now: datetime,
) -> ConfirmedPolicy:
    """Confirm the Admin's `policy`, which may differ from the recommendation.

    The caller checks that the person is an Admin and passes the same `rules_text` that the
    recommendation was made from. `notes` explain the parts that were loosened.
    """
    rules = RulesText(rules_text)
    given = {topic: note.strip() for topic, note in notes.items() if note.strip()}
    problems = [
        _problem(topic, "This quote is not in the rules. Copy it word for word.")
        for topic in topics_with_invented_quotes(policy, rules)
    ]
    problems += [
        _problem(topic, "The rules seem to ban this. Quote the rule text that allows it.")
        for topic in unquoted_permissions(policy)
        if _seems_banned(topic, recommendation.policy, rules)
    ]
    loosened = loosened_topics(recommendation.policy, policy)
    problems += [
        _problem(topic, "This is less strict than recommended. Write down why.")
        for topic in loosened
        if topic not in given
    ]
    problems += [
        _problem(topic, "Quote the rule text that allows this, or write down why.")
        for topic in unquoted_permissions(policy)
        if topic not in given and topic not in loosened
    ]
    if problems:
        raise PolicyRefusedError(tuple(problems))
    return ConfirmedPolicy(policy=policy, rules_text=rules_text, notes=given, last_reviewed_at=now)


def loosened_topics(before: SubredditPolicy, after: SubredditPolicy) -> tuple[Topic, ...]:
    """The parts where `after` allows more, or records fewer restrictions, than `before`."""
    loosened = {
        Topic.STRICTNESS: STRICTNESS_LEVELS.index(after.strictness.value)
        > STRICTNESS_LEVELS.index(before.strictness.value),
        Topic.OUTCOME: OUTCOMES.index(after.outcome.value) > OUTCOMES.index(before.outcome.value),
        Topic.MENTION_CONDITIONS: _dropped(before.mention_conditions, after.mention_conditions),
        Topic.SELF_PROMOTION_LIMITS: _dropped(
            before.self_promotion_limits, after.self_promotion_limits
        ),
        Topic.PROMOTIONAL_THREAD: before.promotional_thread is not None
        and after.promotional_thread != before.promotional_thread,
        Topic.AI_CONTENT: after.ai_content.value is AiContent.ALLOWED
        and before.ai_content.value is not AiContent.ALLOWED,
        Topic.DISCLOSURE: DISCLOSURE_LOOSENESS[after.disclosure.value]
        > DISCLOSURE_LOOSENESS[before.disclosure.value],
        Topic.DISCLOSURE_DETAILS: _dropped(before.disclosure_details, after.disclosure_details),
        Topic.LINKS: after.links.value is LinkRule.ALLOWED
        and before.links.value is not LinkRule.ALLOWED,
        Topic.LINK_CONDITIONS: _dropped(before.link_conditions, after.link_conditions),
        Topic.MIN_ACCOUNT_AGE_DAYS: _lowered(
            before.min_account_age_days, after.min_account_age_days
        ),
        Topic.MIN_KARMA: _lowered(before.min_karma, after.min_karma),
    }
    return tuple(topic for topic, is_looser in loosened.items() if is_looser)


def _seems_banned(topic: Topic, recommended: SubredditPolicy, rules: RulesText) -> bool:
    if topic is Topic.AI_CONTENT:
        return recommended.ai_content.value is AiContent.BANNED or rules.forbids(Subject.AI_WRITING)
    return recommended.links.value is LinkRule.BANNED or rules.forbids(Subject.LINKS)


def _dropped(before: tuple[Statement, ...], after: tuple[Statement, ...]) -> bool:
    """Whether a statement was removed or reworded."""
    return not set(before) <= set(after)


def _lowered(before: Minimum, after: Minimum) -> bool:
    if after.status is MinimumStatus.UNCLEAR:
        return False  # no account passes an unclear minimum
    if before.status is MinimumStatus.UNCLEAR:
        # Entering the number settles it. Saying there is none needs a note.
        return after.status is MinimumStatus.NOT_STATED
    return (after.value or 0) < (before.value or 0)


def _problem(topic: Topic, message: str) -> Reason:
    return Reason(topic=topic, message=message, needs_review=True)
