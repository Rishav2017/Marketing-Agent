"""Reads untrusted sources in a separate process, with a hard time and memory limit.

A hostile or broken file can then only end that process, never the worker. The process gets
no environment variables, so no secrets are within its reach.
"""

import json
import subprocess
import sys
from dataclasses import dataclass
from threading import BoundedSemaphore

import structlog

from reach_copilot.knowledge.child import OUT_OF_MEMORY
from reach_copilot.knowledge.chunks import Chunk

log = structlog.get_logger(__name__)

COMMAND = [sys.executable, "-I", "-m", "reach_copilot.knowledge.child"]
# How many may run at once in one worker process. Together with the memory limit, this
# bounds what a batch of heavy files can take from the machine.
SLOTS = BoundedSemaphore(2)


class SourceError(Exception):
    """This source cannot be indexed, and trying again would not help. Safe to show."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ReadingLimits:
    # A page may take 60 seconds to fetch, so leave time to read it too.
    seconds: int = 90
    megabytes: int = 768


@dataclass(frozen=True)
class ReadSource:
    title: str  # for web pages only
    chunks: list[Chunk]


def read_source(
    kind: str, name: str, data: bytes, limits: ReadingLimits | None = None
) -> ReadSource:
    """`name` is the file name, or the address of a web page. Raises SourceError."""
    limits = limits or ReadingLimits()
    request = {
        "kind": kind,
        "name": name,
        "seconds": limits.seconds,
        "megabytes": limits.megabytes,
    }
    with SLOTS:
        try:
            done = subprocess.run(
                COMMAND,
                input=json.dumps(request).encode() + b"\n" + data,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=limits.seconds,
                env={},
            )
        except subprocess.TimeoutExpired as error:
            raise SourceError(
                "too_slow", "This took too long to read. Split it into smaller files."
            ) from error
    if done.returncode == OUT_OF_MEMORY:
        raise SourceError(
            "too_complex", "This is too complex to read. Split it into smaller files."
        )
    if done.returncode != 0:
        log.error("source_reader_crashed", exit_code=done.returncode)
        raise SourceError(
            "unreadable", "This could not be read. Save a new copy, or paste the text instead."
        )
    answer = json.loads(done.stdout)
    if "error" in answer:
        raise SourceError(*answer["error"])
    return ReadSource(answer["title"], [Chunk(*chunk) for chunk in answer["chunks"]])
