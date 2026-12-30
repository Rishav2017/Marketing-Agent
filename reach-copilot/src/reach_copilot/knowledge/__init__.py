"""Turns uploaded files and page text into clean chunks ready for embedding.

    blocks = extract_file(data, "guide.pdf").blocks
    chunks = chunk_blocks(blocks)

Text from other sources, such as website pages, starts at `text_blocks` or `html_blocks`.
Everything returned is untrusted data, never instructions.
"""

from reach_copilot.knowledge.blocks import Block, text_blocks
from reach_copilot.knowledge.chunks import Chunk, chunk_blocks
from reach_copilot.knowledge.errors import (
    CorruptedFileError,
    EncryptedFileError,
    FileError,
    FileTooLargeError,
    NoReadableTextError,
    TypeMismatchError,
    UnsupportedTypeError,
)
from reach_copilot.knowledge.extract import ExtractedFile, extract_file
from reach_copilot.knowledge.file_types import FileType
from reach_copilot.knowledge.html import html_blocks

__all__ = [
    "Block",
    "Chunk",
    "CorruptedFileError",
    "EncryptedFileError",
    "ExtractedFile",
    "FileError",
    "FileTooLargeError",
    "FileType",
    "NoReadableTextError",
    "TypeMismatchError",
    "UnsupportedTypeError",
    "chunk_blocks",
    "extract_file",
    "html_blocks",
    "text_blocks",
]
