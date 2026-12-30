"""Offline stand-ins for development and tests. They cost nothing and need no keys."""

import copy
import hashlib
import json
import math
import re
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, Self

from pydantic import BaseModel

from reach_copilot.providers.ai_engines import EngineAnswer, EngineName
from reach_copilot.providers.embeddings import VECTOR_LENGTH
from reach_copilot.providers.llm import LLMReply, LLMRequest, TokenUsage
from reach_copilot.providers.search import PAGE_SIZE, Freshness, SearchResult
from reach_copilot.providers.uses import Attempt, Report, reported

WINDOWS = {Freshness.DAY: timedelta(days=1), Freshness.WEEK: timedelta(days=7)}


class FakeSearch:
    """Returns the given results, or sample threads that stay the same for each query."""

    name = "fake"

    def __init__(self, results: Sequence[SearchResult] | None = None) -> None:
        self._results = results

    def search(
        self,
        query: str,
        *,
        freshness: Freshness = Freshness.ANY,
        page: int = 1,
        limit: int = PAGE_SIZE,
        timeout: float = 15,
    ) -> list[SearchResult]:
        results = self._samples(query, freshness) if self._results is None else self._results
        start = (page - 1) * PAGE_SIZE
        return list(results[start : start + min(limit, PAGE_SIZE)])

    def _samples(self, query: str, freshness: Freshness) -> list[SearchResult]:
        window = WINDOWS.get(freshness)
        now = datetime.now(UTC)
        thread = hashlib.sha256(query.encode()).hexdigest()[:6]
        return [
            SearchResult(
                position=position,
                title=f"Sample thread {position}: {query}",
                url=f"https://www.reddit.com/r/sample/comments/{thread}{position}/sample_thread/",
                snippet=f"Sample snippet about {query}.",
                published_at=now - window * position / (PAGE_SIZE + 1) if window else None,
            )
            for position in range(1, PAGE_SIZE + 1)
        ]


class FakeLLMClient:
    """Gives the scripted replies in order, or a sample that fits the output type.

    A scripted reply can be an output, raw text, or an error to raise.
    """

    def __init__(self, replies: Iterable[BaseModel | str | Exception] | None = None) -> None:
        self._replies = None if replies is None else iter(replies)
        self.requests: list[LLMRequest] = []

    def complete(self, request: LLMRequest, *, timeout: float) -> LLMReply:
        self.requests.append(request)
        if self._replies is None:
            schema = request.output_type.model_json_schema()
            text = json.dumps(sample_value(schema, schema.get("$defs", {})))
        else:
            reply = next(self._replies, None)
            if reply is None:
                raise AssertionError("FakeLLMClient has no scripted replies left")
            if isinstance(reply, Exception):
                raise reply
            text = reply if isinstance(reply, str) else reply.model_dump_json(by_alias=True)
        prompt_words = len(f"{request.instructions} {request.untrusted_content}".split())
        return LLMReply(text, request.model, TokenUsage(prompt_words, len(text.split())))


def sample_value(schema: dict[str, Any], definitions: dict[str, Any]) -> Any:
    """The simplest value for common JSON schemas. Script a reply for stricter types."""
    if "$ref" in schema:
        return sample_value(definitions[schema["$ref"].rsplit("/", 1)[-1]], definitions)
    if "const" in schema:
        return schema["const"]
    if "enum" in schema:
        return schema["enum"][0]
    for choice in ("anyOf", "oneOf"):
        if choice in schema:
            return sample_value(schema[choice][0], definitions)
    match schema.get("type"):
        case "object":
            fields = schema.get("properties", {})
            return {
                name: sample_value(fields[name], definitions) for name in schema.get("required", [])
            }
        case "array":
            count = schema.get("minItems", 0)
            return [sample_value(schema["items"], definitions) for _ in range(count)]
        case "string":
            text = "Sample text".ljust(schema.get("minLength", 0), ".")
            return text[: schema.get("maxLength")]
        case "integer" | "number":
            return schema.get("minimum", 1)
        case "boolean":
            return False
    return None


class FakeEmbeddings:
    """Counts shared words and word parts, so texts with similar wording score closer."""

    def __init__(self, dimension: int = VECTOR_LENGTH, model: str = "fake") -> None:
        self._dimension = dimension
        self._model = model
        self._report: Report | None = None

    def reporting_to(self, report: Report) -> Self:
        provider = copy.copy(self)
        provider._report = report
        return provider

    @property
    def model(self) -> str:
        return self._model

    @property
    def dimension(self) -> int:
        return self._dimension

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        with reported(self._report) as attempts:
            attempts.append(Attempt("fake", TokenUsage(sum(len(text.split()) for text in texts))))
            return [self._vector(text) for text in texts]

    def embed_query(self, text: str) -> list[float]:
        return self.embed([text])[0]

    def _vector(self, text: str) -> list[float]:
        vector = [0.0] * self._dimension
        # Blank text still needs a direction: cosine distance is undefined for all zeros.
        for word in re.findall(r"\w+", text.lower()) or [""]:
            padded = f" {word} "
            for part in [word, *(padded[i : i + 3] for i in range(len(padded) - 2))]:
                digest = hashlib.sha256(part.encode()).digest()
                vector[int.from_bytes(digest[:8]) % self._dimension] += 1
        length = math.hypot(*vector)
        return [value / length for value in vector]


class FakeAIEngine:
    def __init__(self, name: EngineName, *, text: str | None = None, urls: Sequence[str] = ()):
        self._name = name
        self._text = text
        self._urls = urls

    @property
    def name(self) -> EngineName:
        return self._name

    def ask(self, question: str) -> EngineAnswer:
        if self._text is not None:
            return EngineAnswer(
                engine=self._name,
                model="fake-model",
                text=self._text,
                cited_urls=list(self._urls),
            )
        return EngineAnswer(
            engine=self._name,
            model="fake-model",
            text=f"Sample {self._name} answer to: {question}",
            cited_urls=[f"https://example.com/{self._name}"],
        )
