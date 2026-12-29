"""What the checks return."""

import enum
from collections.abc import Iterable

from pydantic import BaseModel, ConfigDict


class CheckStatus(enum.StrEnum):
    PASS = "pass"
    NEEDS_REVISION = "needs_revision"
    BLOCKED = "blocked"


SEVERITY = {CheckStatus.PASS: 0, CheckStatus.NEEDS_REVISION: 1, CheckStatus.BLOCKED: 2}


class Check(enum.StrEnum):
    WORD_COUNT = "word_count"
    PLAIN_TEXT = "plain_text"
    LINKS = "links"
    PRODUCT_MENTIONS = "product_mentions"
    DISCLOSURE = "disclosure"
    INDEPENDENCE = "independence"
    EXPERIENCE_SLOT = "experience_slot"
    SIMILARITY = "similarity"
    MARKETING = "marketing"


class Code(enum.StrEnum):
    """Stable: stored results and the frontend may depend on these."""

    OK = "ok"
    EMPTY = "empty"
    TEXT_TOO_LONG = "text_too_long"
    TOO_FEW_WORDS = "too_few_words"
    TOO_MANY_WORDS = "too_many_words"
    FORMATTING = "formatting"
    LINK_NOT_ALLOWED = "link_not_allowed"
    POSSIBLE_LINK = "possible_link"
    PRODUCT_NOT_ALLOWED = "product_not_allowed"
    COMPANY_NOT_ALLOWED = "company_not_allowed"
    TOO_MANY_PRODUCT_MENTIONS = "too_many_product_mentions"
    POSSIBLE_PRODUCT_MENTION = "possible_product_mention"
    DISCLOSURE_MISSING = "disclosure_missing"
    DISCLOSURE_NOT_SET_UP = "disclosure_not_set_up"
    DISCLOSURE_MAY_BE_NEEDED = "disclosure_may_be_needed"
    FALSE_INDEPENDENCE = "false_independence"
    EXPERIENCE_NOT_ADDED = "experience_not_added"
    NEAR_COPY = "near_copy"
    SIMILAR_TO_PAST_REPLY = "similar_to_past_reply"
    MARKETING_LANGUAGE = "marketing_language"


class Span(BaseModel):
    """Part of the text that was checked, as `text[start:end]`.

    Positions count Unicode code points. JavaScript strings count differently after an emoji,
    so the frontend must slice `Array.from(text)`.
    """

    model_config = ConfigDict(frozen=True)

    start: int
    end: int

    def contains(self, other: "Span") -> bool:
        return self.start <= other.start and other.end <= self.end

    def overlaps(self, other: "Span") -> bool:
        return self.start < other.end and other.start < self.end


class CheckResult(BaseModel):
    """One line of the checklist. The message can be shown to the user."""

    model_config = ConfigDict(frozen=True)

    check: Check
    status: CheckStatus
    code: Code
    message: str
    spans: tuple[Span, ...] = ()
    # For similarity: which of the given past replies is closest, counted from 0.
    past_reply: int | None = None


class ReplyCheck(BaseModel):
    model_config = ConfigDict(frozen=True)

    status: CheckStatus
    word_count: int
    results: tuple[CheckResult, ...]


def passed(check: Check, message: str) -> CheckResult:
    return CheckResult(check=check, status=CheckStatus.PASS, code=Code.OK, message=message)


def needs_revision(
    check: Check, code: Code, message: str, spans: Iterable[Span] = ()
) -> CheckResult:
    return CheckResult(
        check=check,
        status=CheckStatus.NEEDS_REVISION,
        code=code,
        message=message,
        spans=tuple(spans),
    )


def blocked(check: Check, code: Code, message: str, spans: Iterable[Span] = ()) -> CheckResult:
    return CheckResult(
        check=check, status=CheckStatus.BLOCKED, code=code, message=message, spans=tuple(spans)
    )


def worst(results: Iterable[CheckResult]) -> CheckStatus:
    return max((result.status for result in results), key=SEVERITY.__getitem__)
