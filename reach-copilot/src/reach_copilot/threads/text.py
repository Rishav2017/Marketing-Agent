"""Tidies titles and snippets from search results. They are outside text, never trusted."""

import re
import unicodedata

from reach_copilot.platforms import get_adapter

MAX_TITLE_LENGTH = 300
MAX_SNIPPET_LENGTH = 1000

CUT_OFF = re.compile(r"\s*(?:\.\.\.|\u2026)$")


def clean(text: str, max_length: int, platform: str) -> str | None:
    """One line that can be stored, without usernames. None if nothing is left."""
    text = "".join(" " if unicodedata.category(char) in ("Cc", "Cs") else char for char in text)
    text = " ".join(text.split())
    text = get_adapter(platform).without_usernames(text)
    return text[:max_length].rstrip() or None


def better_text(saved: str | None, new: str | None) -> str | None:
    """The new text, unless it is empty or only a shortened copy of the saved one."""
    if new is None:
        return saved
    if saved is not None and CUT_OFF.search(new) and saved.startswith(CUT_OFF.sub("", new)):
        return saved
    return new
