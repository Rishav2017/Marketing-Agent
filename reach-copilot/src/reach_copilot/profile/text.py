"""Tidies and checks short texts typed by people or suggested by the AI.

Error messages never repeat the text itself.
"""

import unicodedata
from collections.abc import Callable

from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import LinkProblem, Platform


def make_key(text: str) -> str:
    """Two texts are the same item when their keys match: case and extra spaces are ignored."""
    return unicodedata.normalize("NFC", " ".join(text.split()).casefold())


def one_line(max_length: int) -> Callable[[str], str]:
    def clean(text: str) -> str:
        return check(unicodedata.normalize("NFC", " ".join(text.split())), max_length)

    return clean


def paragraphs(max_length: int) -> Callable[[str], str]:
    """Like `one_line`, but keeps line breaks."""

    def clean(text: str) -> str:
        lines = "\n".join(" ".join(line.split()) for line in text.splitlines()).strip()
        return check(unicodedata.normalize("NFC", lines), max_length)

    return clean


def check(text: str, max_length: int) -> str:
    if not text:
        raise ValueError("Enter some text.")
    # Control characters and broken Unicode cannot be stored or shown.
    if any(unicodedata.category(char) in ("Cc", "Cs") and char != "\n" for char in text):
        raise ValueError("Remove the hidden control characters.")
    if not any(char.isalnum() for char in text):
        raise ValueError("Use at least one letter or number.")
    if len(text) > max_length:
        raise ValueError(f"Use at most {max_length} characters.")
    return text


def subreddit_name(text: str) -> str:
    name = get_adapter(Platform.REDDIT).parse_community(text)
    if isinstance(name, LinkProblem):
        raise ValueError(name.message)
    return name
