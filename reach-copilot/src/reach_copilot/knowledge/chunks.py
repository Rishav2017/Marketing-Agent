"""Splits blocks into chunks for embedding.

Sizes are in characters, not tokens. Tokens depend on the embedding model, which may change,
while characters give the same chunks everywhere. 1,200 characters is about 300 English
tokens. The maximum leaves room for scripts that use a few tokens per character.
"""

import re
import unicodedata
from collections.abc import Iterable, Iterator
from dataclasses import dataclass

from reach_copilot.knowledge.blocks import Block

TARGET_SIZE = 1_200
MAX_SIZE = 1_600
OVERLAP = 150
MAX_HEADING_SIZE = 200

PARAGRAPH_END = re.compile(r"\n{2,}")
SENTENCE_END = re.compile(r"[.!?…؟۔।॥][\"'”’)\]]*\s+(?![a-z])|[。！？｡][”’」』）]*\s*")
LINE_END = re.compile(r"\n")
WORD_END = re.compile(r"\s+")

ZERO_WIDTH_JOINER = "\u200d"
SKIN_TONES = "\U0001f3fb\U0001f3fc\U0001f3fd\U0001f3fe\U0001f3ff"


@dataclass(frozen=True)
class Chunk:
    text: str
    order: int  # 0 for the first chunk of the source
    heading: str | None  # the nearest heading at or above the chunk
    page: int | None  # counted from 1, for PDFs only


@dataclass(frozen=True)
class Section:
    text: str
    heading: str | None
    page: int | None


def chunk_blocks(
    blocks: Iterable[Block],
    *,
    target: int = TARGET_SIZE,
    maximum: int = MAX_SIZE,
    overlap: int = OVERLAP,
) -> list[Chunk]:
    """Split at headings and page changes, then paragraphs, sentences, lines and words.

    Every character of the blocks lands in a chunk, except whitespace at the edges.
    Neighbouring chunks of one section share up to `overlap` characters.
    """
    if not (0 <= overlap <= target // 2 and 2 <= target <= maximum):
        raise ValueError("Chunk sizes need overlap <= target / 2 and 2 <= target <= maximum")
    chunks: list[Chunk] = []
    for section in split_sections(blocks):
        for text in split_text(section.text, target, maximum, overlap):
            chunks.append(Chunk(text, len(chunks), section.heading, section.page))
    return chunks


def split_sections(blocks: Iterable[Block]) -> Iterator[Section]:
    texts: list[str] = []
    heading: str | None = None
    page: int | None = None
    has_body = False
    for block in blocks:
        # Headings with nothing between them, such as a title and subtitle, stay together.
        if texts and (block.page != page or (block.is_heading and has_body)):
            yield Section("\n\n".join(texts), heading, page)
            texts, has_body = [], False
        if block.is_heading:
            heading = shorten(block.text)
        else:
            has_body = True
        page = block.page
        texts.append(block.text)
    if texts:
        yield Section("\n\n".join(texts), heading, page)


def shorten(heading: str) -> str:
    heading = " ".join(heading.split())
    if len(heading) <= MAX_HEADING_SIZE:
        return heading
    return heading[: MAX_HEADING_SIZE - 1] + "…"


def split_text(text: str, target: int, maximum: int, overlap: int) -> Iterator[str]:
    start = 0
    while True:
        window = text[start : start + maximum + 1]
        if len(window) <= maximum:
            break
        end = start + find_end(window, target, maximum)
        if chunk := text[start:end].strip():
            yield chunk
        if not text[end:].strip():
            return
        start = end - overlap + find_overlap_start(text[end - overlap : end])
    if chunk := window.strip():
        yield chunk


def find_end(window: str, target: int, maximum: int) -> int:
    """Where to end a chunk: past the middle of the target, so chunks always move forward."""
    smallest = target // 2 + 1
    for boundary in (PARAGRAPH_END, SENTENCE_END, LINE_END, WORD_END):
        ends = [match.end() for match in boundary.finditer(window, 0, maximum)]
        within_target = [end for end in ends if smallest <= end <= target]
        if within_target:
            return within_target[-1]
        if boundary is not PARAGRAPH_END:
            beyond_target = [end for end in ends if target < end]
            if beyond_target:
                return beyond_target[0]
    for end in range(maximum, smallest - 1, -1):
        if can_cut(window, end):
            return end
    return maximum


def find_overlap_start(tail: str) -> int:
    for boundary in (SENTENCE_END, WORD_END):
        match = boundary.search(tail)
        if match and match.end() < len(tail):
            return match.end()
    return next((start for start in range(1, len(tail)) if can_cut(tail, start)), len(tail))


def can_cut(text: str, position: int) -> bool:
    """False inside an emoji sequence or between a letter and its accent."""
    before, after = text[position - 1], text[position]
    return not (
        before == ZERO_WIDTH_JOINER
        or after == ZERO_WIDTH_JOINER
        or after in SKIN_TONES
        or unicodedata.category(after).startswith("M")
    )
