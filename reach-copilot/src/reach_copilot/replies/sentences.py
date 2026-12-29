"""Splitting a reply into sentences, so that a problem can be shown where it is."""

import re
from dataclasses import dataclass

from reach_copilot.replies.checks import Span

# A full stop before a small letter is more likely "e.g. this" than the end of a sentence.
_BREAK = re.compile(
    r"(?<=[.!?\u2026])[\"'\u201d\u2019)\]]{0,3}\s+(?=[^\sa-z])|(?<=[。！？])|[\r\n\u2028\u2029]+"
)


@dataclass(frozen=True)
class Sentence:
    text: str
    span: Span


def split_sentences(text: str) -> list[Sentence]:
    """Every sentence with at least one letter or digit, in order."""
    sentences = []
    start = 0
    for end in [*(match.end() for match in _BREAK.finditer(text)), len(text)]:
        piece = text[start:end]
        first = start + len(piece) - len(piece.lstrip())
        piece = piece.strip()
        if any(map(str.isalnum, piece)):
            sentences.append(Sentence(piece, Span(start=first, end=first + len(piece))))
        start = end
    return sentences
