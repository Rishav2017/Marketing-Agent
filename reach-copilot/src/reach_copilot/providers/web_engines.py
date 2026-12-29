"""ChatGPT, Perplexity and Gemini, through their official APIs.

Gemini answers without Google Search. Google's terms for "Grounding with Google Search" forbid
analyzing such answers, collecting their links, and showing them to anyone but the person who
asked, and all of that is what a visibility check does. See docs/architecture.md.
"""

import re
from abc import ABC, abstractmethod
from typing import Any, ClassVar

import httpx2
from pydantic import BaseModel, SecretStr, ValidationError

from reach_copilot.providers.ai_engines import EngineAnswer, EngineName, InlineCitation
from reach_copilot.providers.calls import ProviderError, call_provider

# Searching and thinking can take a minute or more.
TIMEOUT_SECONDS = 120.0
TOTAL_TIMEOUT_SECONDS = 150.0

# Perplexity marks its sources in the text, as [1] or [web:1].
MARKER = re.compile(r"\[(?:web:)?(\d{1,6})\]", re.ASCII)


class Annotation(BaseModel):
    type: str = ""
    url: str | None = None
    start_index: int | None = None
    end_index: int | None = None


class Part(BaseModel):
    type: str
    text: str | None = None
    annotations: list[Annotation] | None = None


class SearchResult(BaseModel):
    id: int
    url: str


class Item(BaseModel):
    """One step of the work: a search, a thought or a part of the answer."""

    type: str
    content: list[Part] | None = None
    results: list[SearchResult] | None = None


class Answer(BaseModel):
    status: str
    model: str


class ResponsesAnswer(Answer):
    output: list[Item]


class InteractionsAnswer(Answer):
    steps: list[Item]


class WebEngine(ABC):
    name: ClassVar[EngineName]
    url: ClassVar[str]
    default_model: ClassVar[str | None] = None

    def __init__(
        self,
        api_key: SecretStr,
        *,
        model: str | None = None,
        transport: httpx2.BaseTransport | None = None,
    ) -> None:
        self._model = model or self.default_model
        # Safe to share between threads. It does not follow redirects.
        self._client = httpx2.Client(
            headers=self.headers(api_key.get_secret_value()), transport=transport
        )

    def ask(self, question: str) -> EngineAnswer:
        body = self.body(question)

        def call(timeout: float) -> EngineAnswer:
            response = self._client.post(self.url, json=body, timeout=timeout)
            response.raise_for_status()
            try:
                return self.read(response.content)
            except ValidationError:
                pass
            # Raised out here so that the error, which holds the answer, is not attached.
            raise ProviderError(self.name, "answered in an unexpected shape", retryable=True)

        return call_provider(
            self.name, call, timeout=TIMEOUT_SECONDS, total_timeout=TOTAL_TIMEOUT_SECONDS
        )

    def headers(self, key: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {key}"}

    @abstractmethod
    def body(self, question: str) -> dict[str, Any]: ...

    @abstractmethod
    def read(self, content: bytes) -> EngineAnswer: ...

    def answer(
        self, answer: Answer, text: str, citations: list[InlineCitation], *, searched_web: bool
    ) -> EngineAnswer:
        if answer.status != "completed":
            raise ProviderError(
                self.name, "did not finish its answer", retryable=answer.status == "failed"
            )
        return EngineAnswer(
            engine=self.name,
            model=answer.model,
            text=text,
            cited_urls=list(dict.fromkeys(citation.url for citation in citations)),
            citations=citations,
            searched_web=searched_web,
        )


class ChatGPT(WebEngine):
    """https://developers.openai.com/api/docs/guides/tools-web-search"""

    name = EngineName.CHATGPT
    url = "https://api.openai.com/v1/responses"
    default_model = "gpt-6.3-astra"

    def body(self, question: str) -> dict[str, Any]:
        # The model decides whether to search, as it does for people.
        tools = [{"type": "web_search"}]
        return {"model": self._model, "input": question, "tools": tools, "store": False}

    def read(self, content: bytes) -> EngineAnswer:
        answer = ResponsesAnswer.model_validate_json(content)
        text, citations = join_parts(answer.output, "message", "output_text")
        searched = any(item.type == "web_search_call" for item in answer.output)
        return self.answer(answer, text, citations, searched_web=searched)


class Perplexity(WebEngine):
    """https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/how-to

    The "fast" effort level replaces the older Sonar models. It chooses the model unless one is
    set, searches the web and marks its sources.
    """

    name = EngineName.PERPLEXITY
    url = "https://api.perplexity.ai/v1/agent"

    def body(self, question: str) -> dict[str, Any]:
        body = {
            "effort": "fast",
            "input": question,
            "tools": [{"type": "web_search"}],
            "store": False,
        }
        return body | ({"model": self._model} if self._model else {})

    def read(self, content: bytes) -> EngineAnswer:
        answer = ResponsesAnswer.model_validate_json(content)
        text, citations = join_parts(answer.output, "message", "output_text")
        searches = [item for item in answer.output if item.type == "search_results"]
        found = {result.id: result.url for item in searches for result in item.results or []}
        citations += [
            InlineCitation(url=found[int(marker[1])], start=marker.start(), end=marker.end())
            for marker in MARKER.finditer(text)
            if int(marker[1]) in found
        ]
        citations.sort(key=lambda citation: citation.start)
        return self.answer(answer, text, citations, searched_web=bool(searches))


class Gemini(WebEngine):
    """https://aistudio.google.com/docs/interactions"""

    name = EngineName.GEMINI
    url = "https://generativelanguage.googleapis.com/v1beta/interactions"
    default_model = "gemini-helium"

    def headers(self, key: str) -> dict[str, str]:
        return {"x-goog-api-key": key, "Api-Revision": "2026-05-20"}

    def body(self, question: str) -> dict[str, Any]:
        return {"model": self._model, "input": question, "store": False}

    def read(self, content: bytes) -> EngineAnswer:
        answer = InteractionsAnswer.model_validate_json(content)
        text, _ = join_parts(answer.steps, "model_output", "text")
        return self.answer(answer, text, [], searched_web=False)


def join_parts(
    items: list[Item], item_type: str, part_type: str
) -> tuple[str, list[InlineCitation]]:
    """The whole answer as one text, with its citations placed in that text."""
    text = ""
    citations = []
    for item in items:
        if item.type != item_type:
            continue
        for part in item.content or []:
            if part.type != part_type or not part.text:
                continue
            text += "\n\n" if text else ""
            for note in part.annotations or []:
                if note.type != "url_citation" or not note.url:
                    continue
                start, end = note.start_index or 0, note.end_index or 0
                if not 0 <= start <= end <= len(part.text):
                    start = end = 0  # Still a source, but its place is unknown.
                citations.append(
                    InlineCitation(url=note.url, start=len(text) + start, end=len(text) + end)
                )
            text += part.text
    return text, citations
