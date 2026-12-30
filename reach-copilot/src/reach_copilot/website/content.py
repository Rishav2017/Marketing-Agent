"""Turns HTML into a title, readable text and links."""

import codecs
import re
from itertools import islice

import httpx2
from bs4 import BeautifulSoup
from bs4.element import NavigableString, PageElement, Tag

from reach_copilot.website.addresses import parse_url
from reach_copilot.website.results import FetchError, Reason

# A parsed page takes far more memory than its text, and the worker reads several at once.
MAX_TAGS = 100_000
MAX_TITLE_LENGTH = 300
MAX_LINKS = 500

# Python also has codecs, such as punycode, that a hostile page could use to waste time.
TEXT_CODECS = re.compile(r"utf|ascii|iso|cp\d|koi8|gb|big5|euc|shift_jis|mac|tis")

DROPPED_TAGS = set(
    "script style noscript template svg canvas iframe object nav head select".split()
)
DROPPED_ROLES = {"navigation", "menu", "menubar", "search"}
HIDDEN_STYLE = re.compile(r"display\s*:\s*none|visibility\s*:\s*hidden", re.IGNORECASE)
HEADINGS = {f"h{level}": "#" * level for level in range(1, 7)}
BLOCK_TAGS = set(
    "address article aside blockquote body br dd details div dl dt fieldset figcaption figure "
    "footer form header hr li main ol p pre section summary table tr ul".split()
) | set(HEADINGS)
LINE_MARKERS = {"-", *HEADINGS.values()}
END_OF_BLOCK = "\0"  # cannot appear in parsed HTML


def parse_html(body: bytes, charset: str | None) -> BeautifulSoup:
    """Uses the character set the server named, or else the one named in the page."""
    source: str | bytes = body
    try:
        if charset and TEXT_CODECS.match(codecs.lookup(charset).name):
            source = body.decode(charset, "replace")
    except LookupError:
        pass
    tags = source.count("<") if isinstance(source, str) else source.count(b"<")
    if tags > MAX_TAGS:
        raise FetchError(Reason.TOO_LARGE)
    return BeautifulSoup(source, "lxml")


def page_title(soup: BeautifulSoup) -> str:
    title = soup.title.get_text() if soup.title else ""
    return " ".join(title.split())[:MAX_TITLE_LENGTH]


def page_text(soup: BeautifulSoup) -> str:
    """One line per block, with headings as "## Heading" and list items as "- item"."""
    parts: list[str] = []
    # Walked without recursion, since pages can be nested very deeply. Plain strings on the
    # stack are our own line breaks and markers.
    stack: list[PageElement | str] = [soup]
    while stack:
        node = stack.pop()
        if type(node) is str:
            parts.append(node)
        elif type(node) is NavigableString:  # not comments, scripts and the like
            parts.append(re.sub(r"\s+", " ", node))
        elif isinstance(node, Tag) and not _is_dropped(node):
            before, after = _spacing(node.name)
            stack.append(after)
            stack.extend(reversed(node.contents))
            stack.append(before)
    return _tidy("".join(parts))


def page_links(soup: BeautifulSoup, page_url: httpx2.URL) -> list[httpx2.URL]:
    """Web addresses the page links to, including those in its menus."""
    base = page_url
    base_tag = soup.find("base", href=True)
    if isinstance(base_tag, Tag):
        base = _join(page_url, str(base_tag["href"])) or page_url
    addresses = dict.fromkeys(str(link["href"]) for link in soup.find_all("a", href=True))
    links = (_join(base, address) for address in islice(addresses, MAX_LINKS))
    return [link for link in links if link]


def _join(base: httpx2.URL, address: str) -> httpx2.URL | None:
    try:
        return parse_url(str(base.join(address.strip())))
    except (httpx2.InvalidURL, ValueError, FetchError):
        return None


def _is_dropped(tag: Tag) -> bool:
    return (
        tag.name in DROPPED_TAGS
        or tag.has_attr("hidden")
        or str(tag.get("aria-hidden", "")).lower() == "true"
        or str(tag.get("role", "")).lower() in DROPPED_ROLES
        or bool(HIDDEN_STYLE.search(str(tag.get("style", ""))))
    )


def _spacing(name: str) -> tuple[str, str]:
    if name in HEADINGS:
        return f"\n\n{HEADINGS[name]} ", f"\n{END_OF_BLOCK}\n"
    if name == "li":
        return "\n- ", f"\n{END_OF_BLOCK}\n"
    if name in BLOCK_TAGS:
        return "\n", "\n"
    if name in ("td", "th"):
        return " ", " "
    return "", ""


def _tidy(text: str) -> str:
    lines: list[str] = []
    marker = ""
    for raw_line in text.split("\n"):
        line = " ".join(raw_line.split())
        if line in LINE_MARKERS:
            marker = line  # its text is in a block of its own, on a later line
        elif line == END_OF_BLOCK:
            marker = ""
        elif line:
            if marker and line.split(" ")[0] not in LINE_MARKERS:
                line = f"{marker} {line}"
            marker = ""
            if line.startswith("#") and lines:
                lines.append("")
            lines.append(line)
    return "\n".join(lines)
