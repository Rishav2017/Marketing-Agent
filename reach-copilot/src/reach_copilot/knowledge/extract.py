"""Turns an uploaded file into blocks of clean text. Works in memory and never uses the network."""

from dataclasses import dataclass

from reach_copilot.knowledge.blocks import Block, text_blocks
from reach_copilot.knowledge.errors import FileTooLargeError, NoReadableTextError
from reach_copilot.knowledge.file_types import FileType, detect_type
from reach_copilot.knowledge.html import html_blocks
from reach_copilot.knowledge.limits import MAX_FILE_BYTES, MEGABYTE
from reach_copilot.knowledge.pdf import pdf_blocks
from reach_copilot.knowledge.word import word_blocks


@dataclass(frozen=True)
class ExtractedFile:
    file_type: FileType
    blocks: list[Block]


def extract_file(data: bytes, file_name: str) -> ExtractedFile:
    """Read a file, or raise a FileError. Run it in a background job: see limits.py."""
    if len(data) > MAX_FILE_BYTES:
        raise FileTooLargeError(
            f"This file is larger than {MAX_FILE_BYTES // MEGABYTE} MB. "
            "Split it into smaller files."
        )
    if not data.strip():
        raise NoReadableTextError("This file is empty.")

    file_type, text = detect_type(data, file_name)
    if file_type is FileType.PDF:
        blocks = pdf_blocks(data)
    elif file_type is FileType.DOCX:
        blocks = word_blocks(data)
    elif file_type is FileType.HTML:
        blocks = html_blocks(text)
    else:
        blocks = text_blocks(text)

    if not blocks:
        raise NoReadableTextError(no_text_message(file_type))
    return ExtractedFile(file_type, blocks)


def no_text_message(file_type: FileType) -> str:
    if file_type is FileType.PDF:
        return (
            "This PDF has no readable text. It may be a scan. "
            "Run text recognition (OCR) on it, or upload a version with real text."
        )
    return "This file has no readable text."
