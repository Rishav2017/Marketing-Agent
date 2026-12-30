"""Reads the visible text of an HTML page. Links, pictures and scripts are never loaded."""

import re
from collections.abc import Iterator

from bs4 import BeautifulSoup
from bs4.element import NavigableString, Tag

from reach_copilot.knowledge.blocks import Block, BlockBuilder
from reach_copilot.knowledge.errors import FileTooLargeError, damage_reported
from reach_copilot.knowledge.limits import MAX_HTML_CHARACTERS, MAX_HTML_TAGS

MAX_LIST_INDENT = 4

SKIPPED = frozenset(
    "head script style noscript template svg iframe object nav button select textarea".split()
)
HEADINGS = frozenset(["h1", "h2", "h3", "h4", "h5", "h6"])
LISTS = frozenset(["ul", "ol", "menu"])
BLOCKS = frozenset(
    "address article aside blockquote body caption center dd details dialog div dl dt fieldset "
    "figcaption figure footer form header hr html legend main p pre search section summary "
    "table tbody tfoot thead".split()
)


def html_blocks(source: str) -> list[Block]:
    if len(source) > MAX_HTML_CHARACTERS or source.count("<") > MAX_HTML_TAGS:
        raise FileTooLargeError("This HTML page is too large. Split it into smaller files.")
    with damage_reported():
        reader = HtmlReader()
        reader.read(BeautifulSoup(source, "html.parser"))
        return reader.builder.build()


class HtmlReader:
    def __init__(self) -> None:
        self.builder = BlockBuilder()
        self._parts: list[str] = []
        self._item_prefix = ""
        self._item_numbers: list[int | None] = []  # one per open list, None for bullets
        self._cell_counts: list[int] = []  # one per open table row
        self._in_heading = False
        self._in_pre = 0

    def read(self, root: Tag) -> None:
        # A loop instead of recursion, because pages can be nested very deeply.
        open_tags: list[tuple[Tag, Iterator[object]]] = [(root, iter(root.contents))]
        while open_tags:
            tag, contents = open_tags[-1]
            node = next(contents, None)
            if node is None:
                self._leave(tag)
                open_tags.pop()
            elif isinstance(node, Tag):
                if node.name not in SKIPPED:
                    self._enter(node)
                    open_tags.append((node, iter(node.contents)))
            elif type(node) is NavigableString:  # subclasses hold comments and declarations
                self._parts.append(node if self._in_pre else re.sub(r"\s+", " ", node))
        self._flush()

    def _enter(self, tag: Tag) -> None:
        name = tag.name
        if name == "br":
            self._parts.append("\n")
        elif name in HEADINGS:
            self._flush()
            self._in_heading = True
        elif name in ("td", "th") and self._cell_counts:
            if self._cell_counts[-1]:
                self._parts.append(" | ")
            self._cell_counts[-1] += 1
        elif name == "tr":
            self._flush()
            self._cell_counts.append(0)
        elif name in LISTS:
            self._break()
            self._item_numbers.append(0 if name == "ol" else None)
        elif name == "li":
            self._break()
            self._start_item()
        elif name in BLOCKS:
            self._break()
        if name == "pre":
            self._in_pre += 1

    def _leave(self, tag: Tag) -> None:
        name = tag.name
        if name in HEADINGS:
            self._flush()
            self._in_heading = False
        elif name == "tr":
            self._flush()
            self._cell_counts.pop()
        elif name in LISTS:
            self._break()
            self._item_numbers.pop()
        elif name == "li":
            self._break()
            self._item_prefix = ""
        elif name in BLOCKS:
            self._break()
        if name == "pre":
            self._in_pre -= 1

    def _start_item(self) -> None:
        number = self._item_numbers[-1] if self._item_numbers else None
        if number is None:
            self._item_prefix = "- "
        else:
            self._item_numbers[-1] = number + 1
            self._item_prefix = f"{number + 1}. "

    def _break(self) -> None:
        """End the current line, unless it is a heading or table row that must stay whole."""
        if self._in_heading or self._cell_counts:
            self._parts.append(" ")
        else:
            self._flush()

    def _flush(self) -> None:
        text = "".join(self._parts)
        self._parts.clear()
        if not text.strip(" |\n"):
            return
        if self._in_heading:
            self.builder.add(" ".join(text.split()), is_heading=True)
        elif self._cell_counts:
            self.builder.add_row(" ".join(text.split()))
        elif self._item_numbers or self._item_prefix:
            indent = "  " * min(len(self._item_numbers) - 1, MAX_LIST_INDENT)
            self.builder.add_row(indent + self._item_prefix + text.strip())
            self._item_prefix = ""
        else:
            self.builder.add(text if self._in_pre else text.strip())
