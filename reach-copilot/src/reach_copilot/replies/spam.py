"""Signs that a reply will be read as spam, found with ordinary code. Warnings, never a block.

- It moves people to private messages, a profile or an offer code.
- It shouts: four or more words in capitals in a row, "!!", or three exclamation marks.
- It says the same sentence twice.
- It opens with the same sentence as two or more past replies, which the similarity check
  misses when the rest differs.
"""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from reach_copilot.replies.checks import Span
from reach_copilot.replies.checks.folding import FoldedText, fold, words
from reach_copilot.replies.sentences import Sentence, split_sentences

MIN_SHOUTED_WORDS = 4
MAX_EXCLAMATION_MARKS = 2
MIN_REPEATED_WORDS = 5
MIN_SAME_OPENINGS = 2

_LURES = re.compile(
    r"\b(?:dm|pm|message|inbox) (?:me|us)\b|\b(?:send|shoot|drop) (?:me|us) an? (?:dm|pm|message)\b"
    r"|\b(?:my|our) dms are open\b"
    r"|\blinks? (?:is |are )?in (?:my|our|the) (?:bio|profile|comments?)\b"
    r"|\b(?:check|see|visit|look at) (?:out )?(?:my|our) (?:bio|profile)\b"
    r"|\b(?:promo|discount|coupon|referral|voucher) codes?\b"
)
_SHOUTED = re.compile(rf"\b[A-Z]{{2,}}(?:[ ,]+[A-Z]{{2,}}\b){{{MIN_SHOUTED_WORDS - 1},}}")


@dataclass(frozen=True)
class SpamSignal:
    message: str
    spans: tuple[Span, ...]


def find_spam_signals(
    text: str, *, past_replies: Sequence[str] = (), statement: str = ""
) -> list[SpamSignal]:
    """`statement` is the publisher's disclosure, which is meant to be repeated."""
    signals = []
    folded = FoldedText(text)
    lures = [folded.span(*match.span()) for match in _LURES.finditer(folded.text)]
    if lures:
        signals.append(
            SpamSignal(
                "This pulls people away from the thread. Give the help in the reply itself.",
                tuple(lures),
            )
        )
    shouted = [_span(match) for match in _SHOUTED.finditer(text)]
    if shouted:
        signals.append(SpamSignal("Write this without the capitals.", tuple(shouted)))
    marks = [_span(match) for match in re.finditer(r"!+", text)]
    if sum(mark.end - mark.start for mark in marks) > MAX_EXCLAMATION_MARKS or any(
        mark.end - mark.start > 1 for mark in marks
    ):
        signals.append(SpamSignal("Use fewer exclamation marks.", tuple(marks)))

    own_words = tuple(words(fold(statement)))
    sentences = _long_sentences(text, own_words)
    seen = set()
    repeated = []
    for sentence, spoken in sentences:
        if spoken in seen:
            repeated.append(sentence.span)
        seen.add(spoken)
    if repeated:
        signals.append(SpamSignal("This sentence is there twice. Remove one.", tuple(repeated)))
    if sentences:
        first, opening = sentences[0]
        same = sum(
            any(spoken == opening for _, spoken in _long_sentences(past, own_words)[:1])
            for past in past_replies
        )
        if same >= MIN_SAME_OPENINGS:
            signals.append(
                SpamSignal(
                    f"{same} past replies open with this same sentence. Start differently.",
                    (first.span,),
                )
            )
    return signals


def _long_sentences(
    text: str, statement: tuple[str, ...]
) -> list[tuple[Sentence, tuple[str, ...]]]:
    spoken: Iterable[tuple[Sentence, tuple[str, ...]]] = (
        (sentence, tuple(words(fold(sentence.text)))) for sentence in split_sentences(text)
    )
    return [
        (sentence, said)
        for sentence, said in spoken
        if len(said) >= MIN_REPEATED_WORDS and said != statement
    ]


def _span(match: re.Match[str]) -> Span:
    return Span(start=match.start(), end=match.end())
