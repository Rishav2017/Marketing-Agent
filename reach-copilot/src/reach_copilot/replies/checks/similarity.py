"""How much of a reply repeats a past one.

The method: cut both texts into every run of three words in a row, ignoring case and
punctuation, and take the share of runs they have in common, measured against the shorter
text. 0 means no three words in a row are shared, 1 means the shorter text is wholly inside
the other. The order of sentences does not matter. Changing one word breaks three runs, so
swapping a word in every sentence still leaves most of them, while two people answering the
same question share very few.

The disclosure statement and the experience slot are left out, since they repeat on purpose.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from reach_copilot.replies.checks.folding import FoldedText, Token, fold, words
from reach_copilot.replies.checks.honesty import find_statement
from reach_copilot.replies.checks.results import Span
from reach_copilot.replies.checks.slot import find_experience_slots

RUN_LENGTH = 3

# Share of common runs from which a reply needs revision, and from which it is blocked.
SIMILAR = 0.25
NEAR_COPY = 0.6

# A very short text is measured as if it had this many runs, so that one common sentence
# does not make it a copy.
MIN_RUNS = 20

Run = tuple[str, ...]


@dataclass(frozen=True)
class Closest:
    index: int
    share: float
    # The shared passages in the reply being checked.
    spans: list[Span]


def find_closest(text: FoldedText, past_replies: Sequence[str], statement: str) -> Closest | None:
    if not past_replies:
        return None
    ignored = [*find_statement(text, statement), *find_experience_slots(text.original)]
    ours = _places_of_runs(
        [
            token
            for token in text.tokens
            if not any(text.span(token.start, token.end).overlaps(span) for span in ignored)
        ]
    )
    statement_runs = _runs(words(fold(statement)))
    best: tuple[float, int, set[Run]] | None = None
    for index, past in enumerate(past_replies):
        theirs = _runs(words(fold(past))) - statement_runs
        common = ours.keys() & theirs
        share = len(common) / max(MIN_RUNS, min(len(ours), len(theirs)))
        if common and (best is None or share > best[0]):
            best = share, index, common
    if best is None:
        return None
    share, index, common = best
    places = (place for run in common for place in ours[run])
    return Closest(index, share, _merged(text.span(start, end) for start, end in places))


def _runs(text: Sequence[str]) -> set[Run]:
    return set(zip(*(text[offset:] for offset in range(RUN_LENGTH)), strict=False))


def _places_of_runs(text: Sequence[Token]) -> dict[Run, list[tuple[int, int]]]:
    places: dict[Run, list[tuple[int, int]]] = {}
    for first in range(len(text) - RUN_LENGTH + 1):
        run = text[first : first + RUN_LENGTH]
        key = tuple(token.text for token in run)
        places.setdefault(key, []).append((run[0].start, run[-1].end))
    return places


def _merged(spans: Iterable[Span]) -> list[Span]:
    merged: list[Span] = []
    for span in sorted(spans, key=lambda span: span.start):
        if merged and span.start <= merged[-1].end:
            end = max(span.end, merged[-1].end)
            merged[-1] = Span(start=merged[-1].start, end=end)
        else:
            merged.append(span)
    return merged
