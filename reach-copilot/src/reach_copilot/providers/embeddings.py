"""Turning text into vectors, so similar texts can be found."""

from collections.abc import Sequence
from typing import Protocol, Self

from reach_copilot.providers.uses import Report

VECTOR_LENGTH = 1024  # vector columns in the database use this length


class EmbeddingProvider(Protocol):
    @property
    def model(self) -> str:
        """Saved with each vector, because those of different models cannot be compared."""
        ...

    @property
    def dimension(self) -> int:
        """The length of every vector."""
        ...

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Return one vector per text to store, in the same order."""
        ...

    def embed_query(self, text: str) -> list[float]:
        """Return the vector to search stored texts with."""
        ...

    def reporting_to(self, report: Report) -> Self:
        """The same provider, telling `report` what each call used up."""
        ...
