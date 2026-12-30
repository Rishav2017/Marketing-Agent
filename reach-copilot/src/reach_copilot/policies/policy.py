"""What is recorded about a subreddit's rules, and the AI's proposal for it."""

import enum
from typing import Annotated, Self

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from reach_copilot.policies.rules_text import MAX_RULES_LENGTH, RulesText

MAX_TEXT_LENGTH = 500


class Topic(enum.StrEnum):
    """The parts of a policy. Each is the name of a field in `SubredditPolicy`."""

    STRICTNESS = "strictness"
    OUTCOME = "outcome"
    MENTION_CONDITIONS = "mention_conditions"
    SELF_PROMOTION_LIMITS = "self_promotion_limits"
    PROMOTIONAL_THREAD = "promotional_thread"
    AI_CONTENT = "ai_content"
    DISCLOSURE = "disclosure"
    DISCLOSURE_DETAILS = "disclosure_details"
    LINKS = "links"
    LINK_CONDITIONS = "link_conditions"
    MIN_ACCOUNT_AGE_DAYS = "min_account_age_days"
    MIN_KARMA = "min_karma"


class Strictness(enum.StrEnum):
    LOW = "low"
    MODERATE = "moderate"
    HIGH = "high"
    VERY_HIGH = "very_high"


class Outcome(enum.StrEnum):
    MENTION_ALLOWED = "mention_allowed"  # under the stated conditions
    HELP_ONLY = "help_only"
    PROMOTIONAL_THREAD_REQUIRED = "promotional_thread_required"
    SKIP = "skip"


class ProposedOutcome(enum.StrEnum):
    """The AI may also say the rules are unclear. A policy may not."""

    MENTION_ALLOWED = "mention_allowed"
    HELP_ONLY = "help_only"
    PROMOTIONAL_THREAD_REQUIRED = "promotional_thread_required"
    SKIP = "skip"
    UNCLEAR = "unclear"


class AiContent(enum.StrEnum):
    ALLOWED = "allowed"
    BANNED = "banned"
    UNCLEAR = "unclear"


class LinkRule(enum.StrEnum):
    ALLOWED = "allowed"
    BANNED = "banned"
    UNCLEAR = "unclear"


class DisclosureRule(enum.StrEnum):
    """What the subreddit asks for. We disclose with every mention in any case."""

    REQUIRED = "required"
    NOT_STATED = "not_stated"
    FORBIDDEN = "forbidden"  # for example, a rule against naming your employer
    UNCLEAR = "unclear"


class MinimumStatus(enum.StrEnum):
    STATED = "stated"
    NOT_STATED = "not_stated"
    UNCLEAR = "unclear"


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


def refuse_null_characters(text: str) -> str:
    """Postgres cannot store them."""
    if "\0" in text:
        raise ValueError("Remove the hidden control characters.")
    return text


Text = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TEXT_LENGTH),
    AfterValidator(refuse_null_characters),
]
Quote = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_RULES_LENGTH),
    Field(description="Copied word for word from the rules."),
]


class Conclusion[T](_Model):
    value: T
    quotes: tuple[Quote, ...] = ()


class Statement(_Model):
    """One condition, limit or detail in plain words, with the rule text it comes from."""

    text: Text
    quote: Quote


class Minimum(_Model):
    status: MinimumStatus
    value: Annotated[int, Field(strict=True, ge=1)] | None = None
    quotes: tuple[Quote, ...] = ()

    @model_validator(mode="after")
    def require_a_value_only_when_stated(self) -> Self:
        if (self.status is MinimumStatus.STATED) != (self.value is not None):
            raise ValueError("A minimum has a value exactly when the rules state one")
        return self


ProposedMinimum = Annotated[int, Field(strict=True, ge=0)] | None


class PolicyProposal(_Model):
    """The AI's reading of the rules. Untrusted: use it only through `recommend_policy`."""

    strictness: Conclusion[Strictness]
    outcome: Conclusion[ProposedOutcome]
    mention_conditions: tuple[Statement, ...]
    self_promotion_limits: tuple[Statement, ...]
    promotional_thread: Statement | None = Field(description="Its text is the thread's name.")
    ai_content: Conclusion[AiContent]
    disclosure: Conclusion[DisclosureRule]
    disclosure_details: tuple[Statement, ...]
    links: Conclusion[LinkRule]
    link_conditions: tuple[Statement, ...]
    min_account_age_days: Conclusion[ProposedMinimum] = Field(
        description="Null if not stated. A month is 30 days and a year is 365."
    )
    min_karma: Conclusion[ProposedMinimum] = Field(description="Null if not stated.")


class SubredditPolicy(_Model):
    """A policy's content. It permits nothing until it is part of a `ConfirmedPolicy`."""

    strictness: Conclusion[Strictness]
    outcome: Conclusion[Outcome]
    mention_conditions: tuple[Statement, ...] = ()
    self_promotion_limits: tuple[Statement, ...] = ()
    promotional_thread: Statement | None = None
    ai_content: Conclusion[AiContent]
    disclosure: Conclusion[DisclosureRule]
    disclosure_details: tuple[Statement, ...] = ()
    links: Conclusion[LinkRule]
    link_conditions: tuple[Statement, ...] = ()
    min_account_age_days: Minimum
    min_karma: Minimum

    @model_validator(mode="after")
    def require_grounds_for_mentions(self) -> Self:
        outcome = self.outcome.value
        if outcome not in (Outcome.MENTION_ALLOWED, Outcome.PROMOTIONAL_THREAD_REQUIRED):
            return self
        if not self.outcome.quotes:
            raise ValueError("Product mentions need rule text that allows them")
        if self.disclosure.value is DisclosureRule.FORBIDDEN:
            raise ValueError("Product mentions are impossible where disclosure is forbidden")
        if outcome is Outcome.PROMOTIONAL_THREAD_REQUIRED and self.promotional_thread is None:
            raise ValueError("Name the promotional thread")
        if outcome is Outcome.MENTION_ALLOWED and not (
            self.mention_conditions or self.self_promotion_limits
        ):
            raise ValueError("Product mentions need at least one stated condition or limit")
        return self

    def quotes_for(self, topic: Topic) -> tuple[str, ...]:
        part: Conclusion[object] | Minimum | Statement | tuple[Statement, ...] | None
        part = getattr(self, topic.value)
        if part is None:
            return ()
        if isinstance(part, Statement):
            return (part.quote,)
        if isinstance(part, tuple):
            return tuple(statement.quote for statement in part)
        quotes: tuple[str, ...] = part.quotes
        return quotes


class ConfirmedPolicy(_Model):
    """A policy an Admin confirmed. Only `confirm_policy` should create new ones.

    It carries the rules it was read from, so its quotes are checked again whenever it is
    loaded.
    """

    policy: SubredditPolicy
    rules_text: Annotated[str, Field(max_length=MAX_RULES_LENGTH)]
    # Why the Admin loosened the recommendation, for each part they loosened.
    notes: dict[Topic, Text]
    last_reviewed_at: AwareDatetime

    @model_validator(mode="after")
    def require_grounds(self) -> Self:
        if topics_with_invented_quotes(self.policy, RulesText(self.rules_text)):
            raise ValueError("Every quote must appear in the rules")
        if any(topic not in self.notes for topic in unquoted_permissions(self.policy)):
            raise ValueError("A permission needs rule text or an Admin's note")
        return self


def topics_with_invented_quotes(policy: SubredditPolicy, rules: RulesText) -> list[Topic]:
    return [
        topic
        for topic in Topic
        if any(rules.find(quote) is None for quote in policy.quotes_for(topic))
    ]


def unquoted_permissions(policy: SubredditPolicy) -> list[Topic]:
    topics = []
    if policy.ai_content.value is AiContent.ALLOWED and not policy.ai_content.quotes:
        topics.append(Topic.AI_CONTENT)
    if policy.links.value is LinkRule.ALLOWED and not policy.links.quotes:
        topics.append(Topic.LINKS)
    return topics
