"""Voyage AI embeddings. Claude has no embeddings of its own."""

import copy
from collections.abc import Iterator, Sequence
from typing import Annotated, Literal, Self

import httpx2
from pydantic import BaseModel, Field, SecretStr, ValidationError

from reach_copilot.providers.calls import NEVER_SENT, ProviderError, call_provider
from reach_copilot.providers.embeddings import VECTOR_LENGTH
from reach_copilot.providers.uses import Attempt, Report, TokenUsage, reported

URL = "https://api.voyageai.com/v1/embeddings"
MODEL = "voyage-4"
TIMEOUT_SECONDS = 30.0
# Voyage allows this many texts and tokens in one request to voyage-4.
MAX_TEXTS = 1_000
MAX_TOKENS = 320_000


class Item(BaseModel):
    index: int
    embedding: Annotated[list[float], Field(min_length=VECTOR_LENGTH, max_length=VECTOR_LENGTH)]


class Usage(BaseModel):
    total_tokens: int


class Answer(BaseModel):
    data: list[Item]
    usage: Usage | None = None


class VoyageEmbeddings:
    def __init__(
        self, api_key: SecretStr, *, transport: httpx2.BaseTransport | None = None
    ) -> None:
        self._client = httpx2.Client(
            headers={"Authorization": f"Bearer {api_key.get_secret_value()}"}, transport=transport
        )
        self._report: Report | None = None

    def reporting_to(self, report: Report) -> Self:
        provider = copy.copy(self)
        provider._report = report
        return provider

    @property
    def dimension(self) -> int:
        return VECTOR_LENGTH

    @property
    def model(self) -> str:
        return MODEL

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        with reported(self._report) as attempts:
            return [
                vector
                for batch in batches(texts)
                for vector in self._request(batch, "document", attempts)
            ]

    def embed_query(self, text: str) -> list[float]:
        with reported(self._report) as attempts:
            [vector] = self._request([text], "query", attempts)
            return vector

    def _request(
        self,
        texts: Sequence[str],
        input_type: Literal["document", "query"],
        attempts: list[Attempt],
    ) -> list[list[float]]:
        body = {
            # Blank texts must get a vector too, and may not be sent as they are.
            "input": [text if text.strip() else "." for text in texts],
            "model": MODEL,
            "input_type": input_type,
            "output_dimension": VECTOR_LENGTH,
            "truncation": True,  # only shortens texts above 32,000 tokens
        }

        def call(timeout: float) -> list[list[float]]:
            attempts.append(Attempt(MODEL))  # until its usage is known
            try:
                response = self._client.post(URL, json=body, timeout=timeout)
                response.raise_for_status()
            except (*NEVER_SENT, httpx2.HTTPStatusError):
                attempts[-1] = Attempt(MODEL, TokenUsage())  # not charged for
                raise
            answer = read_answer(response.content)
            if answer.usage:
                attempts[-1] = Attempt(MODEL, TokenUsage(answer.usage.total_tokens))
            return in_order(answer.data, len(texts))

        return call_provider("embeddings", call, timeout=TIMEOUT_SECONDS)


def batches(texts: Sequence[str]) -> Iterator[list[str]]:
    batch: list[str] = []
    batch_size = 0
    for text in texts:
        # A token is at least one byte, so counting bytes never goes over the token limit.
        size = len(text.encode())
        if batch and (len(batch) == MAX_TEXTS or batch_size + size > MAX_TOKENS):
            yield batch
            batch, batch_size = [], 0
        batch.append(text)
        batch_size += size
    if batch:
        yield batch


def read_answer(content: bytes) -> Answer:
    try:
        return Answer.model_validate_json(content)
    except ValidationError:
        raise unexpected_shape() from None


def in_order(items: list[Item], count: int) -> list[list[float]]:
    items = sorted(items, key=lambda item: item.index)
    if [item.index for item in items] != list(range(count)):
        raise unexpected_shape()
    return [item.embedding for item in items]


def unexpected_shape() -> ProviderError:
    return ProviderError("embeddings", "answered in an unexpected shape", retryable=True)
