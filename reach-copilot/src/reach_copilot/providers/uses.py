"""What a call to a paid service used up, so that it can be counted.

A provider made with `reporting_to(report)` calls `report` once for each piece of work, also
when that fails or is stopped halfway. usage/metered.py is what listens.
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass


@dataclass(frozen=True)
class TokenUsage:
    input_tokens: int = 0
    output_tokens: int = 0

    def __add__(self, other: "TokenUsage") -> "TokenUsage":
        return TokenUsage(
            self.input_tokens + other.input_tokens, self.output_tokens + other.output_tokens
        )


@dataclass(frozen=True)
class Attempt:
    """One request to the service."""

    model: str
    # None when nobody can say, such as after a timeout. That is not the same as nothing.
    usage: TokenUsage | None = None


@dataclass(frozen=True)
class Use:
    """One piece of work with all of its attempts."""

    attempts: tuple[Attempt, ...]
    succeeded: bool
    purpose: str | None = None


Report = Callable[[Use], None]


@contextmanager
def reported(report: Report | None, purpose: str | None = None) -> Iterator[list[Attempt]]:
    """Add each attempt to the list. They are reported however the work ends."""
    attempts: list[Attempt] = []
    succeeded = False
    try:
        yield attempts
        succeeded = True
    finally:
        if report and attempts:
            report(Use(tuple(attempts), succeeded, purpose))
