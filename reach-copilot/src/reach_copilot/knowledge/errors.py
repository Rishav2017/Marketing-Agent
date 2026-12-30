"""Why a file was refused. The message is written for the customer who uploaded it."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import ClassVar


class FileError(Exception):
    """The file cannot be used. `code` is stable and safe to store."""

    code: ClassVar[str]


class UnsupportedTypeError(FileError):
    code = "unsupported_type"


class TypeMismatchError(FileError):
    code = "type_mismatch"


class FileTooLargeError(FileError):
    code = "too_large"


class EncryptedFileError(FileError):
    code = "encrypted"


class CorruptedFileError(FileError):
    code = "corrupted"


class NoReadableTextError(FileError):
    code = "no_readable_text"


@contextmanager
def damage_reported() -> Iterator[None]:
    """Parsers fail in many undocumented ways on damaged files. Report them all as one."""
    try:
        yield
    except (FileError, MemoryError):
        raise
    except Exception as error:
        raise CorruptedFileError(
            "This file is damaged and cannot be read. Open it, save a new copy and upload that."
        ) from error
