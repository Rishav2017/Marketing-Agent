"""Reads the text of a PDF, page by page."""

from io import BytesIO

from pypdf import PasswordType, PdfReader, apply_configuration
from pypdf.errors import LimitReachedError

from reach_copilot.knowledge.blocks import Block, BlockBuilder
from reach_copilot.knowledge.errors import (
    CorruptedFileError,
    EncryptedFileError,
    FileTooLargeError,
    damage_reported,
)
from reach_copilot.knowledge.limits import (
    MAX_PDF_PAGES,
    MAX_PDF_STREAM_BYTES,
    MAX_PDF_STREAM_ITEMS,
    MAX_PDF_STREAM_WORK_BYTES,
)
from reach_copilot.knowledge.pdf_text import FontCache, page_text


def pdf_blocks(data: bytes) -> list[Block]:
    limits = apply_configuration(
        maximum_declared_stream_length=MAX_PDF_STREAM_BYTES,
        array_based_stream_maximum_output_length=MAX_PDF_STREAM_BYTES,
        zlib_maximum_output_length=MAX_PDF_STREAM_BYTES,
        lzw_maximum_output_length=MAX_PDF_STREAM_BYTES,
        run_length_maximum_output_length=MAX_PDF_STREAM_BYTES,
        brotli_maximum_output_length=MAX_PDF_STREAM_BYTES,
        ascii85_maximum_output_length=MAX_PDF_STREAM_BYTES,
        stream_decoding_work_maximum_length=MAX_PDF_STREAM_WORK_BYTES,
        stream_parsing_work_maximum_count=MAX_PDF_STREAM_ITEMS,
        jbig2dec_binary=None,  # never start another program for an uploaded file
    )
    with damage_reported(), limits:
        try:
            return read_pages(data)
        except LimitReachedError as error:
            raise FileTooLargeError(
                "This PDF is too complex to read. Split it into smaller files, "
                "or export the text as a Word or text file."
            ) from error


def read_pages(data: bytes) -> list[Block]:
    reader = PdfReader(BytesIO(data))
    # Many PDFs are encrypted only to restrict editing, and open without a password.
    if reader.is_encrypted and reader.decrypt("") is PasswordType.NOT_DECRYPTED:
        raise EncryptedFileError(
            "This PDF needs a password to open. Remove the password and upload it again."
        )
    page_count = len(reader.pages)
    if page_count == 0:
        raise CorruptedFileError("This PDF has no pages. Export it again and upload the new file.")
    if page_count > MAX_PDF_PAGES:
        raise FileTooLargeError(
            f"This PDF has {page_count:,} pages. The limit is {MAX_PDF_PAGES:,}. "
            "Split it into smaller files."
        )
    builder = BlockBuilder()
    fonts = FontCache()
    for number, page in enumerate(reader.pages, start=1):
        builder.add(page_text(page, fonts), page=number)
    return builder.build()
