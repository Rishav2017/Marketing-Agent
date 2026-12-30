"""The searches that scan jobs use: Google's, and those of connected research tools."""

import uuid
from collections.abc import Callable
from functools import lru_cache

from redis import Redis
from sqlalchemy.orm import Session

from reach_copilot.db import database_url
from reach_copilot.providers.build import build_google_search
from reach_copilot.providers.metered_search import GoogleSearch
from reach_copilot.providers.uses import Use
from reach_copilot.redis_client import build_redis
from reach_copilot.research.search import ResearchSearch, build_research, has_tools
from reach_copilot.settings import Settings
from reach_copilot.tenancy import ORGANIZATION
from reach_copilot.usage.connection import usage_session
from reach_copilot.usage.limits import limit_for
from reach_copilot.usage.metered import record_use
from reach_copilot.usage.meters import Meter
from reach_copilot.usage.models import Operation


def google_is_set_up() -> bool:
    return Settings().search_provider != "none"


@lru_cache(maxsize=1)
def google_search() -> GoogleSearch:
    """One for each worker process, because it keeps connections open. Tests replace it.

    Each organization's plan sets its budget, and every search is recorded for it.
    """
    settings = Settings()
    budget_for, report = metering(settings)
    return build_google_search(
        settings, build_redis(settings), budget_for=budget_for, report=report
    )


def research_is_set_up(session: Session) -> bool:
    return has_tools(Settings(), session)


def research_reader(session: Session) -> ResearchSearch | None:
    """What can fetch a thread's text for this session's organization, if anything can."""
    return build_research(Settings(), session, session.info[ORGANIZATION])


def research_search(session: Session) -> GoogleSearch | None:
    """The research tools for this session's organization, with the same budget and records.

    None if it has none that is ready. Never use this for rankings.
    """
    settings = Settings()
    provider = build_research(settings, session, session.info[ORGANIZATION])
    if provider is None:
        return None
    budget_for, report = metering(settings)
    return GoogleSearch(
        provider,
        research_redis(),
        monthly_budget=settings.search_monthly_budget,
        calls_per_second=settings.search_calls_per_second,
        budget_for=budget_for,
        report=report,
        cache_scope=provider.cache_scope,
    )


@lru_cache(maxsize=1)
def research_redis() -> Redis:
    return build_redis(Settings())


def metering(
    settings: Settings,
) -> tuple[Callable[[uuid.UUID], int], Callable[[uuid.UUID, Use], None]]:
    """How to look up an organization's budget, and how to record what it used."""
    url = database_url(settings)

    def budget_for(organization_id: uuid.UUID) -> int:
        with usage_session(url, organization_id) as session:
            return limit_for(session, Meter.SEARCHES)

    def report(organization_id: uuid.UUID, use: Use) -> None:
        record_use(url, organization_id, Operation.SEARCH, use)

    return budget_for, report
