"""Finding Markdown and HTML in text that should be plain.

Numbered steps ("1. Export the list") and a single line starting with a hyphen read naturally
as plain text, so they are allowed. Two or more hyphen, "*" or "+" bullets are not.
"""

import re

from reach_copilot.replies.checks.results import Span

_HTML_TAGS = (
    "a|abbr|b|big|blockquote|body|br|center|code|del|div|em|font|form|h[1-6]|head|hr|html|i"
    "|iframe|img|input|ins|kbd|li|link|mark|meta|ol|p|pre|s|script|small|span|strike|strong"
    "|style|sub|sup|svg|table|tbody|td|th|thead|tr|u|ul|video"
)
_FORMATTING = re.compile(
    r"""
    !?\[[^\[\]\n]{1,300}\]\([^()\n]{1,2000}\)              # [text](link) and images
    | ^[ ]{0,3}\[[^\[\]\n]{1,300}\]:[ \t]*\S+              # [1]: link
    | ```                                                  # code block
    | (?<!\w)`[^`\n]{1,300}`(?!\w)                         # `code`
    | (?<![\w*])\*{1,3}(?=[^\s*])[^*\n]{0,500}[^\s*]\*{1,3}(?![\w*])   # *italic*, **bold**
    | (?<!\w)_{1,3}(?=[^\s_])[^\n_]{0,500}[^\s_]_{1,3}(?!\w)           # _italic_, __bold__
    | ~~(?=\S)[^~\n]{1,500}~~                              # ~~struck out~~
    | ^[ ]{0,3}\#{1,6}[ \t]+\S[^\n]{0,200}                 # heading
    | ^[ ]{0,3}>[ \t]?[^\s][^\n]{0,200}                    # quote, or a hidden spoiler
    | ^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$   # line across
    | ^[ ]{0,3}\|?[ \t]*:?-{3,}:?[ \t]*\|[^\n]{0,300}      # table
    """,
    re.VERBOSE | re.MULTILINE,
)
_HTML = re.compile(
    rf"</?(?:{_HTML_TAGS})(?:\s[^<>=]{{0,200}}=[^<>]{{0,500}})?\s?/?>|<!--"
    r"|&(?:nbsp|amp|lt|gt|quot|apos|\#\d{1,6}|\#x[0-9a-f]{1,6});",
    re.IGNORECASE,
)
_BULLET = re.compile(r"^[ \t]{0,8}[-*+][ \t]+\S", re.MULTILINE)


def find_formatting(text: str) -> list[Span]:
    matches = [*_FORMATTING.finditer(text), *_HTML.finditer(text)]
    bullets = list(_BULLET.finditer(text))
    if len(bullets) > 1:
        matches += bullets
    return sorted(
        (Span(start=match.start(), end=match.end()) for match in matches),
        key=lambda span: span.start,
    )
