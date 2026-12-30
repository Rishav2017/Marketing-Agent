"""Reads the text of a Word document (.docx), which is a zip of XML files.

The archive is checked and unpacked here, within limits. python-docx only sees a clean copy
holding the XML parts, so it never unpacks anything a customer packed.
"""

from collections.abc import Iterator
from io import BytesIO
from typing import Any
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

from docx import Document
from docx.oxml.ns import qn

from reach_copilot.knowledge.blocks import Block, BlockBuilder
from reach_copilot.knowledge.errors import (
    CorruptedFileError,
    EncryptedFileError,
    FileTooLargeError,
    damage_reported,
)
from reach_copilot.knowledge.limits import (
    MAX_DOCX_COMPRESSION_RATIO,
    MAX_DOCX_ENTRIES,
    MAX_DOCX_UNPACKED_BYTES,
)

CONTENT_TYPES = "[Content_Types].xml"
WORD_CONTENT_TYPE = b"wordprocessingml.document.main+xml"
ZIP_ENTRY_SIGNATURE = b"PK\x01\x02"
ZIP_ENCRYPTED = 0x1
MAX_STYLE_PARENTS = 10

BLOCK_WRAPPERS = {qn(tag) for tag in ("w:sdt", "w:sdtContent", "w:customXml", "w:ins", "w:moveTo")}
# Deleted text, and copies of text boxes kept for old versions of Word.
SKIPPED = {
    qn("w:del"),
    qn("w:moveFrom"),
    qn("w:pPr"),
    qn("w:rPr"),
    "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback",
}
SYMBOLS = {
    qn("w:tab"): " ",
    qn("w:ptab"): " ",
    qn("w:br"): "\n",
    qn("w:cr"): "\n",
    qn("w:noBreakHyphen"): "-",
}


def is_word_document(data: bytes) -> bool:
    return WORD_CONTENT_TYPE in unpack(data, only=CONTENT_TYPES).get(CONTENT_TYPES, b"")


def word_blocks(data: bytes) -> list[Block]:
    parts = unpack(data)
    with damage_reported():
        document = Document(repack(parts))
        reader = WordReader(document.styles.element)
        reader.read(document.element.body)
        return reader.builder.build()


def unpack(data: bytes, only: str | None = None) -> dict[str, bytes]:
    """The archive's XML parts. Pictures and other files come back empty, never unpacked."""
    if data.count(ZIP_ENTRY_SIGNATURE) > MAX_DOCX_ENTRIES:
        raise too_large()
    parts: dict[str, bytes] = {}
    unpacked = packed = 0
    with damage_reported(), ZipFile(BytesIO(data)) as archive:
        for entry in archive.infolist():
            if only is not None and entry.filename != only:
                continue
            if not entry.filename.lower().endswith((".xml", ".rels")):
                parts[entry.filename] = b""
                continue
            content = read_entry(archive, entry, MAX_DOCX_UNPACKED_BYTES - unpacked)
            unpacked += len(content)
            packed += entry.compress_size
            if unpacked > packed * MAX_DOCX_COMPRESSION_RATIO:
                raise too_large()
            parts[entry.filename] = content
    return parts


def read_entry(archive: ZipFile, entry: ZipInfo, limit: int) -> bytes:
    if entry.flag_bits & ZIP_ENCRYPTED:
        raise EncryptedFileError(
            "This Word document is protected with a password. "
            "Remove the password and upload it again."
        )
    if entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
        raise CorruptedFileError(
            "This Word document is packed in an unusual way. Open it in Word and save it again."
        )
    # The size an archive declares can be false, so count what really comes out.
    with archive.open(entry) as file:
        content = file.read(limit + 1)
    if len(content) > limit:
        raise too_large()
    return content


def too_large() -> FileTooLargeError:
    return FileTooLargeError(
        "This Word document is too large once unpacked. Split it into smaller files."
    )


def repack(parts: dict[str, bytes]) -> BytesIO:
    file = BytesIO()
    with ZipFile(file, "w", ZIP_STORED) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
    file.seek(0)
    return file


class WordReader:
    """Walks the XML itself: python-docx leaves out tracked insertions and form fields."""

    def __init__(self, styles: Any) -> None:
        self.builder = BlockBuilder()
        self._styles = {style.get(qn("w:styleId")): style for style in styles.iter(qn("w:style"))}

    def read(self, container: Any) -> None:
        for element in container:
            if element.tag == qn("w:p"):
                self._read_paragraph(element)
            elif element.tag == qn("w:tbl"):
                self._read_table(element)
            elif element.tag in BLOCK_WRAPPERS:
                self.read(element)

    def _read_paragraph(self, paragraph: Any) -> None:
        text = "".join(element_text(paragraph)).strip()
        properties = paragraph.find(qn("w:pPr"))
        if self._is_heading(properties):
            self.builder.add(" ".join(text.split()), is_heading=True)
        elif text and self._is_list_item(properties):
            self.builder.add_row(f"- {text}")
        else:
            self.builder.add(text)

    def _read_table(self, table: Any) -> None:
        for row in children(table, qn("w:tr")):
            cells = list(children(row, qn("w:tc")))
            if len(cells) == 1:  # often a box around ordinary text
                self.read(cells[0])
                continue
            texts = [" ".join("".join(element_text(cell)).split()) for cell in cells]
            if any(texts):
                self.builder.add_row(" | ".join(texts))

    def _is_heading(self, properties: Any) -> bool:
        if has_outline_level(properties):
            return True
        return any(
            name == "title" or name.startswith("heading ") or has_outline_level(style_properties)
            for name, style_properties in self._style_chain(properties)
        )

    def _is_list_item(self, properties: Any) -> bool:
        if properties is None:
            return False
        if properties.find(qn("w:numPr")) is not None:
            return True
        return any(
            name.startswith(("list bullet", "list number"))
            for name, _ in self._style_chain(properties)
        )

    def _style_chain(self, properties: Any) -> Iterator[tuple[str, Any]]:
        """The name and paragraph properties of a paragraph's style, then of its parents."""
        style_id = value_of(properties, "w:pStyle")
        for _ in range(MAX_STYLE_PARENTS):
            style = self._styles.get(style_id)
            if style is None:
                return
            yield (value_of(style, "w:name") or "").lower(), style.find(qn("w:pPr"))
            style_id = value_of(style, "w:basedOn")


def element_text(element: Any) -> Iterator[str]:
    for child in element:
        if child.tag == qn("w:t"):
            yield child.text or ""
        elif child.tag in SYMBOLS:
            yield SYMBOLS[child.tag]
        elif child.tag not in SKIPPED:
            yield from element_text(child)
            if child.tag == qn("w:p"):  # inside a table cell or text box
                yield "\n"


def children(element: Any, tag: str) -> Iterator[Any]:
    for child in element:
        if child.tag == tag:
            yield child
        elif child.tag in BLOCK_WRAPPERS:
            yield from children(child, tag)


def value_of(element: Any, tag: str) -> str | None:
    child = None if element is None else element.find(qn(tag))
    return None if child is None else child.get(qn("w:val"))


def has_outline_level(properties: Any) -> bool:
    level = value_of(properties, "w:outlineLvl")
    return level is not None and level != "9"  # 9 means body text
