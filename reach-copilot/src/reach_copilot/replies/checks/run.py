"""Runs every check and turns what they find into messages."""

from collections.abc import Sequence
from dataclasses import dataclass

from reach_copilot.platforms.base import DraftLimits
from reach_copilot.replies.checks.folding import FoldedText, fold, words
from reach_copilot.replies.checks.formatting import find_formatting
from reach_copilot.replies.checks.honesty import find_false_independence, find_statement
from reach_copilot.replies.checks.links import FoundLinks, find_links
from reach_copilot.replies.checks.marketing import find_marketing
from reach_copilot.replies.checks.mentions import Mention, MentionKind, find_mentions
from reach_copilot.replies.checks.results import (
    Check,
    CheckResult,
    CheckStatus,
    Code,
    ReplyCheck,
    Span,
    blocked,
    needs_revision,
    passed,
    worst,
)
from reach_copilot.replies.checks.similarity import NEAR_COPY, SIMILAR, find_closest
from reach_copilot.replies.checks.slot import EXPERIENCE_SLOT, find_experience_slots
from reach_copilot.replies.checks.words import count_words

# The most text we take in for any platform. `DraftLimits.max_characters` is what one allows.
MAX_CHARACTERS = 10_000


@dataclass(frozen=True)
class PolicyAllowance:
    """What the community's confirmed policy allows. Leaving something out never permits it."""

    product_mentions: bool = False
    links: bool = False


@dataclass(frozen=True)
class ReplyContext:
    limits: DraftLimits
    policy: PolicyAllowance
    # Official names of the organization's products, and other names people use for them.
    product_names: Sequence[str]
    product_aliases: Sequence[str]
    company_name: str
    # The publisher's own statement, or None if they have not written one.
    disclosure: str | None
    past_replies: Sequence[str] = ()
    # Names from above that are also ordinary words, beyond the built-in list.
    everyday_names: frozenset[str] = frozenset()


def check_reply(text: str, context: ReplyContext) -> ReplyCheck:
    max_characters = context.limits.max_characters
    if len(text) > max_characters:
        result = blocked(
            Check.WORD_COUNT,
            Code.TEXT_TOO_LONG,
            f"This reply is longer than {max_characters:,} characters. Shorten it, and the "
            "other checks will run.",
        )
        # Counting stays exact, since the page shows this number.
        return ReplyCheck(status=result.status, word_count=count_words(text), results=(result,))

    folded = FoldedText(text)
    statement = context.disclosure or ""
    has_statement = bool(words(fold(statement)))
    disclosures = find_statement(folded, statement)
    links = find_links(folded, [*context.product_names, context.company_name])
    all_mentions = find_mentions(
        folded,
        products=[*context.product_names, *context.product_aliases],
        company=context.company_name,
        everyday_names=context.everyday_names,
        links=links.all,
    )
    # Only one copy of the statement is free.
    mentions = [
        mention
        for mention in all_mentions
        if not (disclosures and disclosures[0].contains(mention.span))
    ]
    word_count = count_words(text)
    results = (
        _check_word_count(word_count, context.limits),
        _check_plain_text(text, context.limits),
        _check_links(links, context.policy),
        _check_product_mentions(mentions, context),
        _check_disclosure(mentions, bool(disclosures), has_statement, statement),
        _check_independence(folded, all_mentions, mentions, disclosures),
        _check_experience_slot(text),
        _check_similarity(folded, context.past_replies, statement),
        _check_marketing(folded),
    )
    return ReplyCheck(status=worst(results), word_count=word_count, results=results)


def _check_word_count(count: int, limits: DraftLimits) -> CheckResult:
    length = "1 word" if count == 1 else f"{count} words"
    if count == 0:
        return blocked(Check.WORD_COUNT, Code.EMPTY, "This reply has no words yet.")
    if count < limits.min_words:
        return needs_revision(
            Check.WORD_COUNT,
            Code.TOO_FEW_WORDS,
            f"This reply has {length}. Write at least {limits.min_words}.",
        )
    if count > limits.max_words:
        return needs_revision(
            Check.WORD_COUNT,
            Code.TOO_MANY_WORDS,
            f"This reply has {length}. Cut it to {limits.max_words} or fewer.",
        )
    return passed(Check.WORD_COUNT, f"{length}, within {limits.min_words} to {limits.max_words}.")


def _check_plain_text(text: str, limits: DraftLimits) -> CheckResult:
    found = find_formatting(text) if limits.plain_text_only else []
    if found:
        return needs_revision(
            Check.PLAIN_TEXT,
            Code.FORMATTING,
            "Remove the marked formatting (Markdown or HTML). Replies should be plain text.",
            found,
        )
    return passed(Check.PLAIN_TEXT, "No formatting to remove.")


def _check_links(links: FoundLinks, policy: PolicyAllowance) -> CheckResult:
    if policy.links:
        return passed(Check.LINKS, "Links are allowed here.")
    if links.certain:
        return blocked(
            Check.LINKS,
            Code.LINK_NOT_ALLOWED,
            "Links are not allowed here, including website names and spelled-out addresses. "
            "Remove the marked text.",
            links.all,
        )
    if links.possible:
        return needs_revision(
            Check.LINKS,
            Code.POSSIBLE_LINK,
            "The marked text looks like a website address, and links are not allowed here. "
            "Remove it, or add the missing space if it is not an address.",
            links.possible,
        )
    return passed(Check.LINKS, "No links.")


def _check_product_mentions(mentions: Sequence[Mention], context: ReplyContext) -> CheckResult:
    check = Check.PRODUCT_MENTIONS
    products = [mention for mention in mentions if mention.kind is MentionKind.PRODUCT]
    certain = [mention for mention in mentions if mention.certain]
    certain_products = [mention for mention in products if mention.certain]
    maximum = context.limits.max_product_mentions if context.policy.product_mentions else 0

    if not context.policy.product_mentions and certain:
        if certain_products:
            return blocked(
                check,
                Code.PRODUCT_NOT_ALLOWED,
                "This community does not allow mentioning your product. Remove the marked names.",
                _spans(certain),
            )
        return blocked(
            check,
            Code.COMPANY_NOT_ALLOWED,
            "This community does not allow promotion, so name your company only in your "
            "disclosure statement. Remove the marked names.",
            _spans(certain),
        )
    if len(certain_products) > maximum:
        allowed = "once" if maximum == 1 else f"{maximum} times"
        return blocked(
            check,
            Code.TOO_MANY_PRODUCT_MENTIONS,
            f"Your product is named {len(certain_products)} times. Name it at most {allowed}, "
            "not counting your disclosure statement.",
            _spans(certain_products),
        )
    # Here nothing certain is wrong. Would the unclear ones be, if they meant the product?
    counted = products if context.policy.product_mentions else mentions
    unclear = [mention for mention in counted if not mention.certain]
    if unclear and len(counted) > maximum:
        return needs_revision(
            check,
            Code.POSSIBLE_PRODUCT_MENTION,
            "The marked words may be read as your product's or company's name, which would be "
            "more than is allowed here. Reword them if so.",
            _spans(unclear),
        )
    if not certain_products:
        return passed(check, "Your product is not named.")
    times = "once" if len(certain_products) == 1 else f"{len(certain_products)} times"
    return passed(check, f"Your product is named {times}, which is allowed here.")


def _check_disclosure(
    mentions: Sequence[Mention], is_present: bool, has_statement: bool, statement: str
) -> CheckResult:
    check = Check.DISCLOSURE
    if is_present:
        return passed(check, "Your disclosure statement is included.")
    if not mentions:
        return passed(check, "Not needed: your product and company are not named.")
    certain = [mention for mention in mentions if mention.certain]
    if not certain:
        return needs_revision(
            check,
            Code.DISCLOSURE_MAY_BE_NEEDED,
            "If the marked words mean your product or company, add your disclosure statement.",
            _spans(mentions),
        )
    if not has_statement:
        return blocked(
            check,
            Code.DISCLOSURE_NOT_SET_UP,
            "This reply names your product or company, but the publisher has no disclosure "
            "statement yet. Add one to their posting identity, or remove the marked names.",
            _spans(certain),
        )
    return blocked(
        check,
        Code.DISCLOSURE_MISSING,
        "This reply names your product or company, so it must include your disclosure "
        f"statement word for word: {_quote(statement)}",
        _spans(certain),
    )


def _check_independence(
    text: FoldedText,
    all_mentions: Sequence[Mention],
    mentions: Sequence[Mention],
    disclosures: Sequence[Span],
) -> CheckResult:
    check = Check.INDEPENDENCE
    is_relevant = bool(disclosures) or any(mention.certain for mention in mentions)
    found = find_false_independence(text, all_mentions, disclosures) if is_relevant else []
    if found:
        return blocked(
            check,
            Code.FALSE_INDEPENDENCE,
            "The marked words make the writer sound independent of the company they work for. "
            "Remove them.",
            found,
        )
    return passed(check, "Nothing hides who the writer works for.")


def _check_experience_slot(text: str) -> CheckResult:
    slots = find_experience_slots(text)
    if slots:
        return blocked(
            Check.EXPERIENCE_SLOT,
            Code.EXPERIENCE_NOT_ADDED,
            f'Replace "{EXPERIENCE_SLOT}" with something you have really done or seen, or '
            "delete it.",
            slots,
        )
    return passed(Check.EXPERIENCE_SLOT, "No unfilled slot is left.")


def _check_similarity(text: FoldedText, past_replies: Sequence[str], statement: str) -> CheckResult:
    check = Check.SIMILARITY
    closest = find_closest(text, past_replies, statement)
    if closest is None or closest.share < SIMILAR:
        return passed(check, "Different enough from your past replies.")
    is_copy = closest.share >= NEAR_COPY
    message = (
        f"About {closest.share:.0%} of the wording is the same as in a past reply. "
        "Rewrite the marked parts for this thread."
    )
    return CheckResult(
        check=check,
        status=CheckStatus.BLOCKED if is_copy else CheckStatus.NEEDS_REVISION,
        code=Code.NEAR_COPY if is_copy else Code.SIMILAR_TO_PAST_REPLY,
        message=message,
        spans=tuple(closest.spans),
        past_reply=closest.index,
    )


def _check_marketing(text: FoldedText) -> CheckResult:
    found = find_marketing(text)
    if found:
        return needs_revision(
            Check.MARKETING,
            Code.MARKETING_LANGUAGE,
            "The marked words sound like advertising. Say it plainly instead.",
            found,
        )
    return passed(Check.MARKETING, "No advertising phrases.")


def _spans(mentions: Sequence[Mention]) -> list[Span]:
    return [mention.span for mention in mentions]


def _quote(statement: str) -> str:
    # Broken characters would make the result impossible to send as JSON.
    return f'"{" ".join(statement.split())}"'.encode(errors="replace").decode()
