"""The outside services we depend on, and how to tell that one is down."""

import enum

from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.llm import LLMError
from reach_copilot.providers.metered_search import (
    SearchBudgetUsedUp,
    SearchNotCounted,
    SearchRateLimited,
)
from reach_copilot.providers.uses import TokenUsage


class Service(enum.StrEnum):
    AI = "ai"
    GOOGLE_SEARCH = "google_search"
    # Those the organization connected itself. See research/.
    RESEARCH_TOOLS = "research_tools"
    EMBEDDINGS = "embeddings"
    EMAIL = "email"


def is_down(error: ProviderError) -> bool:
    """Whether the service failed, and not our own limits or one unusable answer."""
    if isinstance(error, (SearchBudgetUsedUp, SearchRateLimited, SearchNotCounted)):
        return False
    # An AI that used tokens did answer.
    return not (isinstance(error, LLMError) and error.usage != TokenUsage())
