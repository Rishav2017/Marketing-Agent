"""Decides what an uploaded file really is, from its content."""

import re
from enum import StrEnum

from reach_copilot.knowledge.errors import (
    EncryptedFileError,
    TypeMismatchError,
    UnsupportedTypeError,
)
from reach_copilot.knowledge.word import is_word_document


class FileType(StrEnum):
    PDF = "pdf"
    DOCX = "docx"
    HTML = "html"
    TEXT = "text"  # plain text and Markdown, which content alone cannot tell apart


EXTENSIONS = {
    "pdf": FileType.PDF,
    "docx": FileType.DOCX,
    "html": FileType.HTML,
    "htm": FileType.HTML,
    "txt": FileType.TEXT,
    "text": FileType.TEXT,
    "md": FileType.TEXT,
    "markdown": FileType.TEXT,
}
NAMES = {
    FileType.PDF: "a PDF",
    FileType.DOCX: "a Word document",
    FileType.HTML: "an HTML page",
    FileType.TEXT: "a text file",
}
SUPPORTED = "Upload a PDF, Word (.docx), HTML, Markdown or plain text file."

OLD_OFFICE_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
ENCRYPTED_OFFICE_MARK = "EncryptedPackage".encode("utf-16-le")

BYTE_ORDER_MARKS = (  # UTF-32 first, because its mark begins with the UTF-16 one
    (b"\xef\xbb\xbf", "utf-8-sig"),
    (b"\xff\xfe\x00\x00", "utf-32"),
    (b"\x00\x00\xfe\xff", "utf-32"),
    (b"\xff\xfe", "utf-16"),
    (b"\xfe\xff", "utf-16"),
)
# A page may name its encoding. Only real text encodings are allowed.
HTML_CHARSET = re.compile(
    rb"<meta[^>]{1,200}?charset=[\"']?(windows-125\d|iso-8859-\d{1,2}|shift_jis|euc-jp|euc-kr"
    rb"|gb2312|gbk|gb18030|big5|koi8-[ru])\b",
    re.IGNORECASE,
)
CONTROL_CHARACTERS = re.compile(r"[\x00-\x08\x0e-\x1f]")

# The atomic group stops crafted comments from causing endless backtracking.
HTML_START = re.compile(
    r"(?>\s+|\ufeff|<\?xml[^>]*>|<!--.*?-->)*+<(?:!doctype\s+html|html)\b",
    re.IGNORECASE | re.DOTALL,
)
HTML_TAG = re.compile(
    r"<(?:p|div|h[1-6]|ul|ol|table|body|main|article|section|span|br)\b", re.IGNORECASE
)


def detect_type(data: bytes, file_name: str) -> tuple[FileType, str]:
    """The file's type, and its decoded text if it is a text format."""
    extension = file_name.rpartition(".")[2].lower() if "." in file_name else ""
    claimed = EXTENSIONS.get(extension)
    actual, text = inspect(data, claimed)
    if claimed is None:
        raise UnsupportedTypeError(f"This file name does not end in a supported type. {SUPPORTED}")
    if actual is not claimed:
        raise TypeMismatchError(
            f"The file name ends in .{extension}, but the content is {NAMES[actual]}. "
            "Rename the file or upload the right one."
        )
    return actual, text


def inspect(data: bytes, claimed: FileType | None) -> tuple[FileType, str]:
    if data[:1024].lstrip().startswith(b"%PDF-"):
        return FileType.PDF, ""
    if data.startswith(b"PK\x03\x04"):
        if is_word_document(data):
            return FileType.DOCX, ""
        raise UnsupportedTypeError(f"This file is not a Word document. {SUPPORTED}")
    if data.startswith(OLD_OFFICE_SIGNATURE):
        if ENCRYPTED_OFFICE_MARK in data:
            raise EncryptedFileError(
                "This Office file is protected with a password. "
                "Remove the password and upload it again."
            )
        raise UnsupportedTypeError(
            "This is an older Office file. Open it in Word, save it as .docx and upload that."
        )
    text = decode_text(data)
    if HTML_START.match(text) or (claimed is FileType.HTML and HTML_TAG.search(text)):
        return FileType.HTML, text
    if text.lstrip().startswith(("<?xml", "{\\rtf")):
        raise UnsupportedTypeError(f"This type of file is not supported. {SUPPORTED}")
    return FileType.TEXT, text


def decode_text(data: bytes) -> str:
    encoding = find_encoding(data)
    try:
        text = data.decode(encoding)
    except (UnicodeDecodeError, LookupError) as error:
        raise unreadable() from error
    if (len(text) - len(CONTROL_CHARACTERS.sub("", text))) * 100 > len(text):
        raise unreadable()
    return text


def find_encoding(data: bytes) -> str:
    for mark, encoding in BYTE_ORDER_MARKS:
        if data.startswith(mark):
            return encoding
    try:
        data.decode("utf-8")
        return "utf-8"
    except UnicodeDecodeError:
        pass
    if charset := HTML_CHARSET.search(data[:4096]):
        name = charset[1].decode().lower()
        # Browsers read these two as their larger, compatible versions.
        return {"iso-8859-1": "cp1252", "gb2312": "gb18030"}.get(name, name)
    # Old Western European files have few accented letters. Many mean another alphabet,
    # which would turn into nonsense, so ask for a clearer file instead of guessing.
    accented = sum(byte >= 0x80 for byte in data)
    if accented * 3 > len(data):
        raise unreadable()
    return "cp1252"


def unreadable() -> UnsupportedTypeError:
    return UnsupportedTypeError(
        f"This file is not readable text. {SUPPORTED} Save text files with UTF-8 encoding."
    )
