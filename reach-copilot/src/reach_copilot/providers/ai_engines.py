"""AI engines that buyers ask for advice, used for visibility checks."""

import enum
from typing import Protocol

from pydantic import BaseModel, ConfigDict

from reach_copilot.providers.uses import TokenUsage


class EngineName(enum.StrEnum):
    CHATGPT = "chatgpt"
    PERPLEXITY = "perplexity"
    GEMINI = "gemini"


class InlineCitation(BaseModel):
    """A source and the characters of the answer that cite it. Empty if the place is unknown."""

    model_config = ConfigDict(frozen=True)

    url: str
    start: int
    end: int


class EngineAnswer(BaseModel):
    model_config = ConfigDict(frozen=True)

    engine: EngineName
    # The exact model that answered.
    model: str
    text: str
    cited_urls: list[str]
    citations: list[InlineCitation] = []
    # Whether the engine looked on the web for this answer. None if it does not say.
    searched_web: bool | None = None
    # For working out what the answer cost. None if the engine does not say.
    usage: TokenUsage | None = None


class AIEngine(Protocol):
    @property
    def name(self) -> EngineName: ...

    def ask(self, question: str) -> EngineAnswer: ...
