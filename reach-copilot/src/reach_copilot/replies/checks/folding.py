"""Text reduced to what it looks like, so that disguises and typing habits do not matter.

Folding removes invisible characters and accents, ignores case, and turns lookalike letters
into the Latin letters they imitate. Names and phrases are folded the same way before they are
compared, so names in other alphabets still match themselves.
"""

import re
import unicodedata
from dataclasses import dataclass
from functools import cached_property, lru_cache

from reach_copilot.replies.checks.results import Span
from reach_copilot.replies.checks.words import (
    EAST_ASIAN_CHARACTERS,
    INVISIBLE,
    SOUTHEAST_ASIAN_CHARACTERS,
)

# Applied after lower-casing. Cyrillic, Greek, small capitals and a few others.
_LOOKALIKES = str.maketrans(
    "авеікмнорстухјѕԁһԛԝґ" + "αβεζηικμνορτυχ" + "ᴀʙᴄᴅᴇɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ" + "ıłøđɑɡ",
    "abeikmhopctyxjsdhqwr" + "abezhikmvoptux" + "abcdeghijklmnoprstuvwyz" + "ilodag",
)
_PUNCTUATION = {
    **dict.fromkeys("\u2018\u2019\u201b\u02bc\u02b9\u2032\u0060\u00b4\uff07", "'"),
    **dict.fromkeys("\u2010\u2011\u2012\u2013\u2212", "-"),
    **dict.fromkeys("\u2122\u2120", " "),  # Trademark signs would otherwise become letters.
    "\u3002": ".",
}
# Scripts where one word can directly follow another. Korean adds endings to names.
UNSPACED = re.compile(f"[{EAST_ASIAN_CHARACTERS}{SOUTHEAST_ASIAN_CHARACTERS}\uac00-\ud7a3]")
_LETTER = f"[^\\W_{EAST_ASIAN_CHARACTERS}{SOUTHEAST_ASIAN_CHARACTERS}]"
_WORD = re.compile(
    f"[{EAST_ASIAN_CHARACTERS}{SOUTHEAST_ASIAN_CHARACTERS}]|{_LETTER}+(?:'{_LETTER}+)*"
)


@lru_cache(maxsize=4096)
def _fold_character(character: str) -> str:
    if INVISIBLE.match(character):
        return ""
    if character in _PUNCTUATION:
        return _PUNCTUATION[character]
    folded = unicodedata.normalize("NFD", unicodedata.normalize("NFKC", character))
    folded = "".join(part for part in folded if not "\u0300" <= part <= "\u036f")
    return unicodedata.normalize("NFC", folded).casefold().translate(_LOOKALIKES)


def fold(text: str) -> str:
    return "".join(map(_fold_character, text))


@lru_cache(maxsize=4096)
def is_word_character(character: str) -> bool:
    """Letters, digits, and the vowel signs that belong to letters in Hindi and others."""
    return character.isalnum() or unicodedata.category(character).startswith("M")


@dataclass(frozen=True)
class Token:
    text: str
    # Positions in the folded text.
    start: int
    end: int


def words(folded: str) -> list[str]:
    """Words without punctuation or apostrophes, so "I'm" equals "Im"."""
    return [word.replace("'", "") for word in _WORD.findall(folded)]


def tokens(folded: str) -> list[Token]:
    """The same words, with their places."""
    return [
        Token(match[0].replace("'", ""), match.start(), match.end())
        for match in _WORD.finditer(folded)
    ]


class FoldedText:
    """Folded text that remembers where each character came from."""

    def __init__(self, original: str) -> None:
        self.original = original
        pieces = [_fold_character(character) for character in original]
        self.text = "".join(pieces)
        self._origins = [index for index, piece in enumerate(pieces) for _ in piece]

    @cached_property
    def tokens(self) -> list[Token]:
        return tokens(self.text)

    def span(self, start: int, end: int) -> Span:
        """The place in the original text of a non-empty part of the folded text."""
        return Span(start=self._origins[start], end=self._origins[end - 1] + 1)

    def original_character(self, index: int) -> str:
        return self.original[self._origins[index]]

    def is_capital(self, index: int) -> bool:
        return self.original_character(index).isupper()
