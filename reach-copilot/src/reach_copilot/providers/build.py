"""Creates the providers named in the settings."""

import uuid
from collections.abc import Callable

import structlog
from pydantic import SecretStr
from redis import Redis

from reach_copilot.providers.ai_engines import AIEngine, EngineName
from reach_copilot.providers.chat_completions import (
    SERVICES,
    ChatCompletionsClient,
    ChatService,
)
from reach_copilot.providers.claude import ClaudeClient
from reach_copilot.providers.claude_code import ClaudeCodeClient
from reach_copilot.providers.embeddings import EmbeddingProvider
from reach_copilot.providers.fakes import FakeAIEngine, FakeEmbeddings, FakeLLMClient, FakeSearch
from reach_copilot.providers.llm import LLM, LLMClient, Purpose
from reach_copilot.providers.metered_search import GoogleSearch
from reach_copilot.providers.search import NoSearch, SearchProvider
from reach_copilot.providers.serper import SerperSearch
from reach_copilot.providers.uses import Use
from reach_copilot.providers.voyage import VoyageEmbeddings
from reach_copilot.providers.web_engines import ChatGPT, Gemini, Perplexity, WebEngine
from reach_copilot.settings import Settings

log = structlog.get_logger(__name__)

# Used until REACH_LLM_MODEL is set: a strong model, and a cheap fast one for sorting.
CLAUDE_MODEL = "claude-opus-5-6"
CLAUDE_MODELS = {Purpose.CLASSIFICATION: "claude-haiku-5-5"}

WEB_ENGINES: dict[EngineName, type[WebEngine]] = {
    EngineName.CHATGPT: ChatGPT,
    EngineName.PERPLEXITY: Perplexity,
    EngineName.GEMINI: Gemini,
}


class FakeInProductionError(RuntimeError):
    """Production was about to use made-up data, or one person's own Claude plan."""


def build_search(settings: Settings) -> SearchProvider:
    refuse_fake_in_production(settings, "REACH_SEARCH_PROVIDER", settings.search_provider)
    if settings.search_provider == "serper" and settings.serper_api_key:
        return SerperSearch(settings.serper_api_key)
    if settings.search_provider == "none":
        return NoSearch()
    return FakeSearch()


def build_google_search(
    settings: Settings,
    redis: Redis,
    *,
    budget_for: Callable[[uuid.UUID], int] | None = None,
    report: Callable[[uuid.UUID, Use], None] | None = None,
) -> GoogleSearch:
    """What scans use. Create it once per process: it keeps connections open."""
    return GoogleSearch(
        build_search(settings),
        redis,
        monthly_budget=settings.search_monthly_budget,
        calls_per_second=settings.search_calls_per_second,
        budget_for=budget_for,
        report=report,
    )


def build_llm(settings: Settings) -> LLM:
    refuse_fake_in_production(settings, "REACH_LLM_PROVIDER", settings.llm_provider)
    client: LLMClient
    if settings.llm_provider == "anthropic":
        client = ClaudeClient(required_key(settings.llm_api_key or settings.anthropic_api_key))
        model, models = CLAUDE_MODEL, CLAUDE_MODELS
    elif settings.llm_provider == "claude_code":
        client = ClaudeCodeClient()
        model, models = CLAUDE_MODEL, CLAUDE_MODELS
    elif settings.llm_provider == "fake":
        client = FakeLLMClient()
        model, models = "fake-model", {}
    else:
        service = SERVICES.get(settings.llm_provider) or ChatService(str(settings.llm_base_url))
        client = ChatCompletionsClient(service, settings.llm_api_key)
        model, models = settings.llm_model or "", {}  # Settings refuse an empty one.
    if settings.llm_model:
        model, models = settings.llm_model, {}
    return LLM(client, default_model=model, models=models | settings.llm_models)


def build_embeddings(settings: Settings) -> EmbeddingProvider:
    refuse_fake_in_production(settings, "REACH_EMBEDDING_PROVIDER", settings.embedding_provider)
    if settings.embedding_provider == "voyage":
        return VoyageEmbeddings(required_key(settings.voyage_api_key))
    return FakeEmbeddings()


def build_ai_engines(settings: Settings) -> list[AIEngine]:
    """The engines that are switched on. One without its key is left out."""
    engines: list[AIEngine] = []
    for name, provider in settings.ai_engines.items():
        refuse_fake_in_production(settings, "REACH_AI_ENGINES", provider)
        if provider == "fake":
            engines.append(FakeAIEngine(name))
        elif key := settings.ai_engine_key(name):
            engines.append(WEB_ENGINES[name](key, model=settings.ai_engine_models.get(name)))
        else:
            log.warning("ai_engine_has_no_key", engine=name)
    return engines


def required_key(key: SecretStr | None) -> SecretStr:
    if key is None:  # Settings already refuse this
        raise ValueError("this provider needs an API key")
    return key


def refuse_fake_in_production(settings: Settings, variable: str, provider: str) -> None:
    if settings.environment == "production" and provider in ("fake", "claude_code"):
        raise FakeInProductionError(f"{variable} must name a real provider in production")
