"""Clean blocks of text: the common form every source is turned into before chunking."""

import re
import unicodedata
from dataclasses import dataclass

from reach_copilot.knowledge.errors import FileTooLargeError
from reach_copilot.knowledge.limits import MAX_TEXT_CHARACTERS

MAX_INDENT = 8

LINE_BREAKS = re.compile("\r\n|[\r\x0b\x0c\x85\u2028]")
# Ligatures and Arabic letter shapes that PDFs contain instead of the ordinary letters.
LETTER_SHAPES = re.compile("[\ufb00-\ufdff\ufe70-\ufefc]+")
# Invisible characters. Joiners stay: emoji, Persian and Indian scripts need them.
INVISIBLE = dict.fromkeys(
    [
        *(code for code in range(0x20) if chr(code) not in "\n\t"),
        *range(0x7F, 0xA0),
        0xAD,  # soft hyphen
        0x200B,  # zero-width space
        0x2060,  # word joiner
        *range(0x202A, 0x202F),  # text direction overrides
        *range(0x2066, 0x206A),
        0xFEFF,  # byte order mark
        0xFFFE,
        0xFFFF,
        *range(0xE0000, 0xE0080),  # tag characters, able to hide text from a reviewer
    ]
)

HEADING = re.compile(r" {0,3}#{1,6} +(.*?)(?: +#+)?")
UNDERLINE = re.compile(r" {0,3}(?:={3,}|-{3,})")
FENCE = re.compile(r" {0,3}(```|~~~)")


@dataclass(frozen=True)
class Block:
    """A heading, paragraph, list or table, as clean text."""

    text: str
    is_heading: bool = False
    page: int | None = None


def clean_text(text: str) -> str:
    text = LINE_BREAKS.sub("\n", text).replace("\u2029", "\n\n")
    # Join split surrogate pairs and replace stray halves, which cannot be stored.
    text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    text = text.translate(INVISIBLE).replace("\uf0b7", "•")  # Word's bullet symbol
    text = LETTER_SHAPES.sub(lambda match: unicodedata.normalize("NFKC", match[0]), text)
    text = unicodedata.normalize("NFC", text)
    lines = "\n".join(clean_line(line) for line in text.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", lines).strip("\n")


def clean_line(line: str) -> str:
    words = line.split()
    if not words:
        return ""
    indent = len(line) - len(line.lstrip())
    return " " * min(indent, MAX_INDENT) + " ".join(words)


class BlockBuilder:
    """Collects cleaned blocks, and stops when a source holds too much text."""

    def __init__(self) -> None:
        self._blocks: list[tuple[list[str], bool, int | None]] = []
        self._in_rows = False
        self._size = 0

    def add(self, text: str, *, is_heading: bool = False, page: int | None = None) -> None:
        self._add(text, is_heading, page, is_row=False)

    def add_row(self, text: str) -> None:
        """Add a list item or table row. Neighbouring rows stay together in one block."""
        self._add(text, False, None, is_row=True)

    def build(self) -> list[Block]:
        return [Block("\n".join(lines), heading, page) for lines, heading, page in self._blocks]

    def _add(self, text: str, is_heading: bool, page: int | None, *, is_row: bool) -> None:
        text = clean_text(text)
        if not text:
            return
        self._size += len(text)
        if self._size > MAX_TEXT_CHARACTERS:
            raise FileTooLargeError(
                f"This file has more than {MAX_TEXT_CHARACTERS:,} characters of text. "
                "Split it into smaller files."
            )
        if is_row and self._in_rows:
            self._blocks[-1][0].append(text)
        else:
            self._blocks.append(([text], is_heading, page))
        self._in_rows = is_row


def text_blocks(text: str) -> list[Block]:
    """Split plain text or Markdown into blocks. Only Markdown headings are recognized."""
    builder = BlockBuilder()
    paragraph: list[str] = []
    fence = None

    def end_paragraph(is_heading: bool = False) -> None:
        builder.add("\n".join(paragraph), is_heading=is_heading)
        paragraph.clear()

    for line in clean_text(text).split("\n"):
        marker = FENCE.match(line)
        if fence:
            paragraph.append(line)
            if marker and marker[1] == fence:
                fence = None
        elif marker:
            fence = marker[1]
            paragraph.append(line)
        elif not line:
            end_paragraph()
        elif heading := HEADING.fullmatch(line):
            end_paragraph()
            builder.add(heading[1], is_heading=True)
        elif len(paragraph) == 1 and UNDERLINE.fullmatch(line):
            end_paragraph(is_heading=True)
        else:
            paragraph.append(line)
    end_paragraph()
    return builder.build()
