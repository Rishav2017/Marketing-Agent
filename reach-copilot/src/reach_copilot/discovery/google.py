"""The Google search that scan jobs use."""

import uuid
from functools import lru_cache

from reach_copilot.db import database_url
from reach_copilot.providers.build import build_google_search
from reach_copilot.providers.metered_search import GoogleSearch
from reach_copilot.providers.uses import Use
from reach_copilot.redis_client import build_redis
from reach_copilot.settings import Settings
from reach_copilot.usage.connection import usage_session
from reach_copilot.usage.limits import limit_for
from reach_copilot.usage.metered import record_use
from reach_copilot.usage.meters import Meter
from reach_copilot.usage.models import Operation


@lru_cache(maxsize=1)
def google_search() -> GoogleSearch:
    """One for each worker process, because it keeps connections open. Tests replace it.

    Each organization's plan sets its budget, and every search is recorded for it.
    """
    settings = Settings()
    url = database_url(settings)

    def budget_for(organization_id: uuid.UUID) -> int:
        with usage_session(url, organization_id) as session:
            return limit_for(session, Meter.SEARCHES)

    def report(organization_id: uuid.UUID, use: Use) -> None:
        record_use(url, organization_id, Operation.SEARCH, use)

    return build_google_search(
        settings, build_redis(settings), budget_for=budget_for, report=report
    )
