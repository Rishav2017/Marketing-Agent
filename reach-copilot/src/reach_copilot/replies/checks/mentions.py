"""Finding product and company names in a reply.

A name is found whatever its case, accents, lookalike letters or invisible characters, in
these forms (for "Acme CRM"): "acme crm", "AcmeCRM", "acme-crm", "Acme CRM's", "Acme CRMs",
"@acmecrm", "acmecrm.com", "A.c.m.e C.R.M" and "A c m e  C R M". It must stand on its own:
"acmeology" is not a mention, but "MyAcme" and "AcmeBot" are. Names found inside one link
count once. Where a longer name covers a shorter one, only the longer one counts. A company
is also found without its legal ending: "Acme" for "Acme, Inc.".

Everyday words ("Front", "Linear"): a name made only of everyday words counts as a mention
when it is written like a name, which means with a capital that the start of a sentence does
not explain, with an "@" before it, or inside a link. "I asked at the front desk" does not
count, "we moved to Front" does. "Front is good" at the start of a sentence, days of the week
and capitals inside a shouted sentence could be either, so they are reported as unclear. So
is a joined name written as separate small words: "linked in" for "LinkedIn".
"""

import enum
import re
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from functools import lru_cache

from reach_copilot.replies.checks.everyday_words import CAPITALIZED_WORDS, EVERYDAY_WORDS
from reach_copilot.replies.checks.folding import (
    UNSPACED,
    FoldedText,
    fold,
    is_word_character,
)
from reach_copilot.replies.checks.results import Span

SENTENCE_ENDINGS = frozenset(".!?:\u2026\uff01\uff1f")
OPENING_CHARACTERS = frozenset(" \t\"'\u201c\u201d\u00ab([*-\u2022>_")

# What may stand between two words of a name, and between two letters of one word.
_WORD_GAP = r"[\W_]{0,3}"
_LETTER_GAP = r"[-_.*\u00b7\u2022~|]?"
_SYMBOL_GAP = r"(?:\s?[^\w\s]\s?)?"


_LEGAL_ENDING = re.compile(
    r"(?:[\s,]+(?:inc|incorporated|llc|llp|ltd|limited|corp|corporation|co|company|gmbh|ag|bv|sa|sas"
    r"|srl|ab|oy|as|plc|pvt|private|pty|pte)\.?)+$",
    re.IGNORECASE,
)


class MentionKind(enum.StrEnum):
    PRODUCT = "product"
    COMPANY = "company"


@dataclass(frozen=True)
class Mention:
    kind: MentionKind
    span: Span
    # False when an everyday word may or may not be the name.
    certain: bool


class _Reading(enum.Enum):
    NAME = enum.auto()
    UNCLEAR = enum.auto()
    ORDINARY = enum.auto()


@dataclass(frozen=True)
class _Name:
    patterns: tuple[re.Pattern[str], ...]
    words: tuple[str, ...]
    # Written as one word with capitals inside, like "HubSpot".
    joined: bool = False


@lru_cache(maxsize=2048)
def _compile(name: str) -> _Name | None:
    """How to find a name, or None if there is nothing in it to find."""
    folded = FoldedText(name.strip())
    text = folded.text.strip()
    if not text:
        return None
    if sum(map(is_word_character, text)) <= 2 and not all(map(is_word_character, text)):
        # "C++" and "R&D" would match far too much without their symbols.
        return _Name((re.compile(re.escape(text)),), (text,))

    # Split into words, remembering what separated them: "HubSpot" is two words.
    words = [""]
    gaps: list[str] = []
    separator = ""
    for index, character in enumerate(folded.text):
        if not is_word_character(character):
            separator += character
            continue
        starts_word = bool(separator) or (
            index > 0 and folded.is_capital(index) and not folded.is_capital(index - 1)
        )
        if words[-1] and starts_word:
            gaps.append(_WORD_GAP if not separator.strip(" \t\n-_.") else _SYMBOL_GAP)
            words.append("")
        words[-1] += character
        separator = ""
    words_pattern = _join([_join_letters(word, _LETTER_GAP) for word in words], gaps)
    patterns = [re.compile(words_pattern)]
    letters = "".join(words)
    if len(letters) >= 3:
        spelled_out = r"\s{1,3}".join(map(re.escape, letters))
        patterns.append(re.compile(spelled_out))
    if any(map(str.isspace, text)):
        return _Name(tuple(patterns), tuple(words))
    return _Name(tuple(patterns), (letters,), joined=len(words) > 1 and text.isalnum())


def _join_letters(word: str, gap: str) -> str:
    return gap.join(map(re.escape, word))


def _join(words: Sequence[str], gaps: Sequence[str]) -> str:
    pattern = words[0]
    for gap, word in zip(gaps, words[1:], strict=True):
        pattern += gap + word
    return pattern


def find_mentions(
    text: FoldedText,
    *,
    products: Iterable[str],
    company: str,
    everyday_names: Collection[str],
    links: Sequence[Span],
) -> list[Mention]:
    everyday = {fold(name).strip() for name in everyday_names}
    found: list[Mention] = []
    names = [(name, MentionKind.PRODUCT) for name in products]
    for company_name in {company, _LEGAL_ENDING.sub("", company)}:
        names.append((company_name, MentionKind.COMPANY))
    for name, kind in names:
        compiled = _compile(name)
        if compiled is None:
            continue
        is_everyday = fold(name).strip() in everyday or all(
            word in EVERYDAY_WORDS or word in CAPITALIZED_WORDS or len(word) == 1
            for word in compiled.words
        )
        for pattern in compiled.patterns:
            for start, end in _occurrences(text, pattern):
                span = text.span(start, end)
                reading = _Reading.NAME
                if is_everyday and not any(link.contains(span) for link in links):
                    reading = _read_everyday_name(text, start, end)
                elif compiled.joined and _is_written_apart(text, start, end):
                    reading = _Reading.UNCLEAR
                if reading is not _Reading.ORDINARY:
                    found.append(Mention(kind, span, certain=reading is _Reading.NAME))
    return _without_overlaps(found, links)


def _occurrences(text: FoldedText, pattern: re.Pattern[str]) -> Iterable[tuple[int, int]]:
    position = 0
    while match := pattern.search(text.text, position):
        start, end = match.span()
        if _stands_alone(text, start, end):
            yield start, end
            position = end
        else:
            position = start + 1


def _stands_alone(text: FoldedText, start: int, end: int) -> bool:
    if start > 0 and not _is_edge(text, start - 1, start, outside=start - 1):
        return False
    rest = text.text[end : end + 3]
    ending = re.match(r"'?s(?!\w)", rest)
    return bool(ending) or end == len(text.text) or _is_edge(text, end - 1, end, outside=end)


def _is_edge(text: FoldedText, left: int, right: int, *, outside: int) -> bool:
    """Whether a word may end between two neighbouring characters."""
    before, after = text.text[left], text.text[right]
    if not is_word_character(text.text[outside]):
        return True
    if UNSPACED.match(before) or UNSPACED.match(after):
        return True
    if before.isdigit() != after.isdigit():
        return True
    return text.is_capital(right) and not text.is_capital(left)


def _read_everyday_name(text: FoldedText, start: int, end: int) -> _Reading:
    if start > 0 and text.text[start - 1] == "@":
        return _Reading.NAME
    if UNSPACED.match(text.text[start]):
        return _Reading.UNCLEAR
    words = [match.span() for match in re.finditer(r"[^\W_]+", text.text[start:end])]
    if not all(text.is_capital(start + first) for first, _ in words):
        return _Reading.ORDINARY
    if text.text[start:end] in CAPITALIZED_WORDS or _is_shouted(text, start, end):
        return _Reading.UNCLEAR
    if len(words) == 1 and _starts_sentence(text, start):
        return _Reading.UNCLEAR
    return _Reading.NAME


def _is_written_apart(text: FoldedText, start: int, end: int) -> bool:
    """Whether a joined name is written as small words, and not letter by letter."""
    words = re.split(r"\s+", text.text[start:end])
    return (
        any(len(word) > 1 for word in words[1:])
        and not text.original[text.span(start, end).start : text.span(start, end).end].istitle()
    )


def _starts_sentence(text: FoldedText, start: int) -> bool:
    index = start - 1
    while index >= 0 and text.text[index] in OPENING_CHARACTERS:
        index -= 1
    return index < 0 or text.text[index] in SENTENCE_ENDINGS or text.text[index] in "\r\n"


def _is_shouted(text: FoldedText, start: int, end: int) -> bool:
    """Whether the name and a word next to it are both in capitals."""
    span = text.span(start, end)
    if not text.original[span.start : span.end].isupper() or end - start < 2:
        return False
    before = text.original[max(0, span.start - 40) : span.start].split()[-1:]
    after = text.original[span.end : span.end + 40].split()[:1]
    return any(word.isupper() and len(word) > 1 for word in before + after)


def _without_overlaps(mentions: list[Mention], links: Sequence[Span]) -> list[Mention]:
    # At one place the longest name wins, then a certain one, then a product over a company.
    mentions = sorted(
        mentions,
        key=lambda mention: (
            mention.span.start - mention.span.end,
            not mention.certain,
            mention.kind is not MentionKind.PRODUCT,
        ),
    )
    kept: list[Mention] = []
    taken: set[int] = set()
    links_used: set[tuple[Span, MentionKind]] = set()
    for mention in mentions:
        place = range(mention.span.start, mention.span.end)
        link = next((link for link in links if link.contains(mention.span)), None)
        if not taken.isdisjoint(place) or (link and (link, mention.kind) in links_used):
            continue
        kept.append(mention)
        taken.update(place)
        if link:
            links_used.add((link, mention.kind))
    return sorted(kept, key=lambda mention: mention.span.start)
