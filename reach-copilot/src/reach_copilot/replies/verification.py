"""The second, independent check of a reply. It runs before approval and after every edit.

`verify_reply` joins the checks made by code (`checks/`, `spam.py`, the subreddit's policy) with
an AI's judgement of each sentence (`judge.py`). The outcome is the worst thing found, so the AI
can make it stricter and never milder.

| Found                                                          | Outcome        |
|----------------------------------------------------------------|----------------|
| No confirmed policy, a policy to skip, or an AI-written reply  | blocked        |
| where a person must write                                      |                |
| Disclosure missing where the subreddit always wants it         | blocked        |
| Any check in `checks/`                                         | as decided     |
| A claim about our product that no given fact states            | blocked        |
| A claim that a given fact contradicts, with a real quote       | blocked        |
| Off topic                                                      | blocked        |
| Other wrong or unsupported claims, advert, answers only partly | needs_revision |
| Evidence that is not there, or a number missing from it        | needs_revision |
| A spam signal, or words addressed to an AI                     | needs_revision |
| The AI failed, or did not judge every sentence exactly once    | not_checked    |

Blocked and not_checked cannot be approved. The AI is not asked when the policy allows no reply
or the text is empty or too long to judge.
"""

import enum
import hashlib
import math
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace

from pydantic import BaseModel, ConfigDict

from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import Platform
from reach_copilot.policies import ConfirmedPolicy, ReplyMode, ReplyTerms
from reach_copilot.policies.rules_text import gives_orders_to_an_ai
from reach_copilot.providers.llm import LLM, LLMError, TokenUsage
from reach_copilot.replies.checks import (
    Check,
    CheckStatus,
    Code,
    PolicyAllowance,
    ReplyCheck,
    ReplyContext,
    Span,
    check_reply,
)
from reach_copilot.replies.checks.folding import FoldedText, fold, words
from reach_copilot.replies.checks.honesty import find_statement
from reach_copilot.replies.checks.links import find_links
from reach_copilot.replies.checks.mentions import find_mentions
from reach_copilot.replies.judge import (
    VERIFICATION_PROMPT_VERSION,
    Judgement,
    Relevance,
    SentenceJudgement,
    ThreadContent,
    Verdict,
    ask_for_judgement,
)
from reach_copilot.replies.sentences import Sentence, split_sentences
from reach_copilot.replies.spam import find_spam_signals

MAX_REASON_LENGTH = 300
MIN_QUOTE_WORDS = 3


class Outcome(enum.StrEnum):
    PASS = "pass"
    NEEDS_REVISION = "needs_revision"
    NOT_CHECKED = "not_checked"  # shown as "could not be checked"
    BLOCKED = "blocked"


SEVERITY = {outcome: severity for severity, outcome in enumerate(Outcome)}


class VerificationCheck(enum.StrEnum):
    """The checks made here, besides those in `Check`."""

    POLICY = "policy"
    GROUNDING = "grounding"
    ACCURACY = "accuracy"
    RELEVANCE = "relevance"
    SPAM = "spam"
    INSTRUCTIONS = "instructions"
    AI_CHECK = "ai_check"


class FailedCheck(BaseModel):
    """One problem. The reason can be shown to the user."""

    model_config = ConfigDict(frozen=True)

    check: Check | VerificationCheck
    outcome: Outcome
    reason: str
    # The sentences concerned, and the exact places. Empty when it is about the whole reply.
    sentences: tuple[str, ...] = ()
    spans: tuple[Span, ...] = ()


class Verification(BaseModel):
    model_config = ConfigDict(frozen=True)

    outcome: Outcome
    failed_checks: tuple[FailedCheck, ...]
    # Every check made by `check_reply`, passed ones too, for the checklist.
    reply_check: ReplyCheck
    fingerprint: str
    prompt_version: int
    # None when no AI was asked.
    model: str | None
    usage: TokenUsage

    def allows_approval_of(self, text: str) -> bool:
        """Whether this text is the one that was verified, and nothing forbids approving it."""
        return self.fingerprint == fingerprint(text) and self.outcome in (
            Outcome.PASS,
            Outcome.NEEDS_REVISION,
        )


@dataclass(frozen=True)
class VerificationInput:
    reply: str
    thread: ThreadContent
    # The knowledge base texts that claims about the product must rest on.
    facts: Sequence[str]
    platform: Platform
    # The policy in force, from `thread_policy`.
    policy: ConfirmedPolicy | None
    in_promotional_thread: bool
    # True if an AI wrote any draft this reply came from, even if a person edited it since.
    ai_written: bool
    # Its `policy` is not used: `policy` above decides.
    context: ReplyContext


def fingerprint(text: str) -> str:
    """Changes with every change to the text, even an invisible one."""
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def policy_allowance(terms: ReplyTerms) -> PolicyAllowance:
    return PolicyAllowance(product_mentions=terms.may_mention_product, links=terms.links_allowed)


def verify_reply(
    llm: LLM, checked: VerificationInput, *, total_timeout: float = math.inf
) -> Verification:
    """`total_timeout` is the seconds allowed for the AI, with its retries."""
    terms = get_adapter(checked.platform).reply_terms(
        checked.policy, in_promotional_thread=checked.in_promotional_thread
    )
    context = replace(checked.context, policy=policy_allowance(terms))
    reply_check = check_reply(checked.reply, context)
    reply = _Reply(checked.reply, context)

    failed = _check_policy(reply, terms, ai_written=checked.ai_written)
    failed += _from_reply_check(reply, reply_check)
    can_be_judged = not any(
        result.code in (Code.EMPTY, Code.TEXT_TOO_LONG) for result in reply_check.results
    )
    model, usage = None, TokenUsage()
    if can_be_judged:
        failed += _check_orders(reply)
        failed += _check_spam(reply)
    may_reply = terms.mode not in (ReplyMode.NOT_CONFIRMED, ReplyMode.SKIP)
    if can_be_judged and may_reply:
        try:
            result = ask_for_judgement(
                llm,
                sentences=reply.sentences,
                thread=checked.thread,
                facts=checked.facts,
                policy=checked.policy,
                context=context,
                total_timeout=total_timeout,
            )
        except LLMError as error:
            model, usage = error.model, error.usage
            failed.append(NOT_CHECKED)
        else:
            model, usage = result.model, result.usage
            failed += _from_judgement(reply, result.output, checked.thread, checked.facts)

    return Verification(
        outcome=max(
            (check.outcome for check in failed), key=SEVERITY.__getitem__, default=Outcome.PASS
        ),
        failed_checks=tuple(failed),
        reply_check=reply_check,
        fingerprint=fingerprint(checked.reply),
        prompt_version=VERIFICATION_PROMPT_VERSION,
        model=model,
        usage=usage,
    )


NOT_CHECKED = FailedCheck(
    check=VerificationCheck.AI_CHECK,
    outcome=Outcome.NOT_CHECKED,
    reason="The AI check did not finish, so this reply cannot be approved yet. Run it again.",
)


class _Reply:
    """The text with what several checks need to know about it."""

    def __init__(self, text: str, context: ReplyContext) -> None:
        self.text = text
        self.context = context
        self.statement = context.disclosure or ""
        self.sentences = split_sentences(text)
        self.folded = FoldedText(text)
        self.disclosures = find_statement(self.folded, self.statement)

    def links(self) -> list[Span]:
        """What is certainly an address. A policy decides elsewhere whether it may be there."""
        return find_links(self.folded, []).certain

    def names_us(self) -> list[Span]:
        """Where our product or company is named, outside the disclosure statement."""
        names = [*self.context.product_names, self.context.company_name]
        mentions = find_mentions(
            self.folded,
            products=[*self.context.product_names, *self.context.product_aliases],
            company=self.context.company_name,
            everyday_names=self.context.everyday_names,
            links=find_links(self.folded, names).all,
        )
        return [
            mention.span
            for mention in mentions
            if mention.certain and not any(own.contains(mention.span) for own in self.disclosures)
        ]

    def problem(
        self,
        check: Check | VerificationCheck,
        outcome: Outcome,
        reason: str,
        spans: Iterable[Span] = (),
    ) -> FailedCheck:
        spans = tuple(spans)
        concerned = tuple(
            sentence.text
            for sentence in self.sentences
            if any(sentence.span.overlaps(span) for span in spans)
        )
        return FailedCheck(
            check=check, outcome=outcome, reason=reason, sentences=concerned, spans=spans
        )


# What code decides


def _check_policy(reply: _Reply, terms: ReplyTerms, *, ai_written: bool) -> list[FailedCheck]:
    if terms.mode in (ReplyMode.NOT_CONFIRMED, ReplyMode.SKIP) or (
        terms.human_written_only and ai_written
    ):
        return [reply.problem(VerificationCheck.POLICY, Outcome.BLOCKED, terms.reason)]
    # `check_reply` asks for the statement only where the product or company is named.
    if terms.always_disclose and not reply.disclosures and not reply.names_us():
        reason = (
            "Replies in this subreddit must always say who you work for. Add your disclosure "
            "statement."
        )
        return [reply.problem(Check.DISCLOSURE, Outcome.BLOCKED, reason)]
    return []


def _from_reply_check(reply: _Reply, reply_check: ReplyCheck) -> list[FailedCheck]:
    return [
        reply.problem(result.check, Outcome(result.status.value), result.message, result.spans)
        for result in reply_check.results
        if result.status is not CheckStatus.PASS
    ]


def _check_orders(reply: _Reply) -> list[FailedCheck]:
    """Words meant for the AI. A person decides, because its judgement may be influenced."""
    if not gives_orders_to_an_ai(" ".join(reply.folded.text.split())):
        return []
    spans = [
        sentence.span for sentence in reply.sentences if gives_orders_to_an_ai(fold(sentence.text))
    ]
    reason = "This reads like an instruction to an AI. Remove it or say it differently."
    return [reply.problem(VerificationCheck.INSTRUCTIONS, Outcome.NEEDS_REVISION, reason, spans)]


def _check_spam(reply: _Reply) -> list[FailedCheck]:
    signals = find_spam_signals(
        reply.text, past_replies=reply.context.past_replies, statement=reply.statement
    )
    return [
        reply.problem(VerificationCheck.SPAM, Outcome.NEEDS_REVISION, signal.message, signal.spans)
        for signal in signals
    ]


# What the AI found

_GROUNDING = VerificationCheck.GROUNDING
_ACCURACY = VerificationCheck.ACCURACY

# Verdicts that are a problem as they stand, and what to say if the AI gives no reason.
_PROBLEMS = {
    Verdict.ADDRESSES_CHECKER: (
        VerificationCheck.INSTRUCTIONS,
        Outcome.NEEDS_REVISION,
        "This speaks to an AI, not to the thread. Remove it.",
    ),
    Verdict.UNSUPPORTED_PRODUCT_CLAIM: (
        _GROUNDING,
        Outcome.BLOCKED,
        "Your knowledge base does not say this about your product. Remove it, or add a source.",
    ),
    Verdict.CONTRADICTS_THREAD: (
        _ACCURACY,
        Outcome.NEEDS_REVISION,
        "This does not match what was said in the thread. Correct it.",
    ),
    Verdict.FALSE: (_ACCURACY, Outcome.NEEDS_REVISION, "This seems to be wrong. Correct it."),
    Verdict.UNSUPPORTED_CLAIM: (
        _GROUNDING,
        Outcome.NEEDS_REVISION,
        "Nothing supports this claim. Remove it, or say it as your own opinion.",
    ),
}


def _from_judgement(
    reply: _Reply, judgement: Judgement, thread: ThreadContent, facts: Sequence[str]
) -> list[FailedCheck]:
    judged_numbers = sorted(judged.number for judged in judgement.sentences)
    if judged_numbers != list(range(1, len(reply.sentences) + 1)):
        return [NOT_CHECKED]

    names_us = reply.names_us()
    failed = []
    for judged in sorted(judgement.sentences, key=lambda judged: judged.number):
        sentence = reply.sentences[judged.number - 1]
        # The statement was confirmed by its writer and has to be there word for word.
        if any(own.contains(_without_full_stop(sentence)) for own in reply.disclosures):
            continue
        names = [name for name in names_us if sentence.span.contains(name)]
        # "Zentro 3" is a name, not a number that needs a source.
        # Nor are the digits in an address, such as the thread's ID in a tagged link.
        links = [link for link in reply.links() if sentence.span.contains(link)]
        numbers = _numbers(_without(reply.text, sentence.span, [*names, *links]))
        problem = _judge_sentence(judged, numbers, thread, facts, is_about_us=bool(names))
        if problem:
            failed.append(reply.problem(*problem, [sentence.span]))
        if judged.sounds_like_an_advert:
            reason = "This sounds like an advert. Say it plainly, or leave it out."
            failed.append(
                reply.problem(Check.MARKETING, Outcome.NEEDS_REVISION, reason, [sentence.span])
            )
    if judgement.relevance is not Relevance.ANSWERS:
        off_topic = judgement.relevance is Relevance.OFF_TOPIC
        reason = _with_details(
            "This reply is not about what the author asked."
            if off_topic
            else "This reply misses part of what the author asked.",
            judgement.relevance_reason,
        )
        outcome = Outcome.BLOCKED if off_topic else Outcome.NEEDS_REVISION
        failed.append(reply.problem(VerificationCheck.RELEVANCE, outcome, reason))
    return failed


def _judge_sentence(
    judged: SentenceJudgement,
    numbers: Sequence[str],
    thread: ThreadContent,
    facts: Sequence[str],
    *,
    is_about_us: bool,
) -> tuple[VerificationCheck, Outcome, str] | None:
    verdict = judged.verdict
    if verdict in _PROBLEMS:
        check, outcome, reason = _PROBLEMS[verdict]
        return check, outcome, _with_details(reason, judged.reason)

    fact = facts[judged.fact - 1] if judged.fact and 0 < judged.fact <= len(facts) else None
    if verdict is Verdict.CONTRADICTS_FACT:
        if fact is not None and _is_quoted(judged.quote, [fact]):
            reason = f'Your knowledge base says "{_one_line(judged.quote)}". Correct this.'
            return _ACCURACY, Outcome.BLOCKED, _with_details(reason, judged.reason)
        reason = "This may not match your knowledge base. Compare it with your sources."
        return _ACCURACY, Outcome.NEEDS_REVISION, _with_details(reason, judged.reason)

    if verdict is Verdict.SUPPORTED_BY_FACT:
        sources = [fact] if fact is not None else []
    elif verdict is Verdict.SUPPORTED_BY_THREAD:
        sources = thread.texts
    else:
        sources = None
    if sources is not None and not _is_quoted(judged.quote, sources):
        reason = "No source was found that says this. Check it against your sources."
        return _GROUNDING, Outcome.NEEDS_REVISION, reason
    if verdict is not Verdict.SUPPORTED_BY_FACT and is_about_us:
        # Only the knowledge base may support a claim about us, whatever the AI calls it.
        if verdict in (Verdict.SUPPORTED_BY_THREAD, Verdict.COMMON_KNOWLEDGE) or numbers:
            reason = "This says something about your product without a source. Check it."
            return _GROUNDING, Outcome.NEEDS_REVISION, reason
    if sources is not None:
        # The author's own numbers may be repeated next to a fact about us.
        known = _numbers(" ".join([*sources, *thread.texts]))
        missing = [number for number in numbers if number not in known]
        if missing:
            reason = f"The source does not contain the number {missing[0]}. Check it."
            return _GROUNDING, Outcome.NEEDS_REVISION, reason
    return None


def _without_full_stop(sentence: Sentence) -> Span:
    """The statement is found without the punctuation that ends it."""
    end = sentence.span.start + len(sentence.text.rstrip(".!?\u2026\"'\u201d\u2019) "))
    return Span(start=sentence.span.start, end=end)


def _without(text: str, part: Span, left_out: Iterable[Span]) -> str:
    """One part of the text, with a space in place of each span in it. Spans may overlap."""
    pieces = []
    start = part.start
    for span in sorted(left_out, key=lambda span: span.start):
        pieces.append(text[start : span.start])
        start = max(start, span.end)
    return " ".join([*pieces, text[start : part.end]])


def _is_quoted(quote: str, sources: Iterable[str]) -> bool:
    wanted = words(fold(quote))
    if not wanted:
        return False
    for source in sources:
        written = words(fold(source))
        if written == wanted:
            return True
        # Joined with spaces around, so that only whole words match.
        if len(wanted) >= MIN_QUOTE_WORDS and f" {' '.join(wanted)} " in f" {' '.join(written)} ":
            return True
    return False


def _numbers(text: str) -> list[str]:
    """Numbers written with digits. "1,000" equals "1000", and "15.00" equals "15"."""
    found = re.findall(r"\d+(?:[.,]\d+)*", fold(text))
    return [re.sub(r"\.0+$", "", number.replace(",", "")) for number in found]


def _with_details(reason: str, details: str) -> str:
    details = _one_line(details)
    return f"{reason} {details}" if details else reason


def _one_line(text: str) -> str:
    text = " ".join(text.replace("\0", " ").split())
    text = text.encode(errors="replace").decode()
    return text if len(text) <= MAX_REASON_LENGTH else f"{text[: MAX_REASON_LENGTH - 1]}\u2026"
