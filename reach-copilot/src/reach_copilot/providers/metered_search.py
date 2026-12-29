"""The search that scans use: cached, within each organization's budget, and rate limited.

    outcome = google_search.search(organization_id, "best crm reddit", Freshness.DAY)

It fails only with ProviderError. Two kinds have their own type: SearchBudgetUsedUp, which
lasts until the month ends, and SearchRateLimited. `retryable` says if trying later can help.
"""

import hashlib
import json
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import structlog
from pydantic import AwareDatetime, BaseModel, ValidationError
from redis import Redis
from redis.exceptions import RedisError

from reach_copilot.providers.calls import NEVER_SENT, ProviderError, call_provider
from reach_copilot.providers.search import Freshness, SearchProvider, SearchResult
from reach_copilot.providers.uses import Attempt, Use, reported

TIMEOUT_SECONDS = 15.0
MAX_QUERY_LENGTH = 500
# Shorter than the time between scans, so a scheduled scan never sees its own last answer.
CACHE_LIFETIMES = {
    Freshness.ANY: timedelta(hours=24),
    Freshness.WEEK: timedelta(hours=12),
    Freshness.DAY: timedelta(hours=6),
}
# Longer than three slow attempts and the waits between them.
LOCK_SECONDS = 60
BUDGET_KEPT_SECONDS = 40 * 24 * 60 * 60

# Checks both limits and counts the call in one step, so parallel jobs cannot pass a limit.
TAKE = """
if tonumber(redis.call('get', KEYS[1]) or '0') >= tonumber(ARGV[1]) then return 'budget' end
if tonumber(redis.call('get', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return 'rate' end
redis.call('incr', KEYS[1])
redis.call('expire', KEYS[1], ARGV[3])
if redis.call('incr', KEYS[2]) == 1 then redis.call('pexpire', KEYS[2], 1000) end
return 'ok'
"""

log = structlog.get_logger(__name__)


class SearchBudgetUsedUp(ProviderError):
    """The organization has made all of this month's searches. Cached answers still work."""

    def __init__(self, provider: str, limit: int, resets_at: datetime) -> None:
        super().__init__(provider, f"monthly budget of {limit} searches is used up")
        self.limit = limit
        self.resets_at = resets_at


class SearchRateLimited(ProviderError):
    """All organizations together are searching too fast."""

    def __init__(self, provider: str) -> None:
        super().__init__(provider, "too many searches at once", retryable=True)


class SearchNotCounted(ProviderError):
    """Our own Redis is down, so the budget cannot be checked."""


class SearchOutcome(BaseModel):
    results: list[SearchResult]
    # When Google was asked. Earlier than now if the answer came from the cache.
    searched_at: AwareDatetime
    # For our own records. The cache is shared, so do not show this to customers: it can
    # reveal that another organization made the same search.
    from_cache: bool = False


class GoogleSearch:
    def __init__(
        self,
        provider: SearchProvider,
        redis: Redis,
        *,
        monthly_budget: int,
        calls_per_second: int,
        budget_for: Callable[[uuid.UUID], int] | None = None,
        report: Callable[[uuid.UUID, Use], None] | None = None,
        cache_scope: str = "",
    ) -> None:
        """`budget_for` gives an organization's own budget instead of `monthly_budget`.

        `report` hears of every search that was counted. Answers from the cache are not.
        Only searches with the same `cache_scope` share remembered answers.
        """
        self._provider = provider
        self._redis = redis
        self._monthly_budget = monthly_budget
        self._calls_per_second = calls_per_second
        self._budget_for = budget_for
        self._report = report
        self._cache_name = f"{provider.name}:{cache_scope}" if cache_scope else provider.name
        self._take = redis.register_script(TAKE)

    def search(
        self,
        organization_id: uuid.UUID,
        query: str,
        freshness: Freshness = Freshness.ANY,
        *,
        page: int = 1,
        monthly_budget: int | None = None,
    ) -> SearchOutcome:
        """One page of ten Google results. `monthly_budget` replaces the usual budget."""
        query = " ".join(query.split())
        if not query or len(query) > MAX_QUERY_LENGTH or page < 1:
            raise ValueError("a search needs a query of 1 to 500 characters and a page from 1")
        key = cache_key(self._cache_name, query, freshness, page)
        try:
            if cached := self._cached(key):
                return cached
            # Equal searches take turns, so the second one finds the first one's answer.
            with self._redis.lock(
                f"{key}:lock",
                timeout=LOCK_SECONDS,
                blocking_timeout=LOCK_SECONDS,
                raise_on_release_error=False,
            ):
                if cached := self._cached(key):
                    return cached
                budget = monthly_budget
                if budget is None:
                    budget = self.budget_of(organization_id)
                outcome = self._ask_provider(organization_id, query, freshness, page, budget)
                self._remember(key, outcome, CACHE_LIFETIMES[freshness])
                return outcome
        except RedisError as error:
            # Without Redis the budget cannot be checked, so nothing is spent.
            reason = f"cache and budget unavailable ({type(error).__name__})"
            raise SearchNotCounted(self._provider.name, reason, retryable=True) from None

    def budget_of(self, organization_id: uuid.UUID) -> int:
        """Searches the organization may make in a month, before anything is used."""
        return self._budget_for(organization_id) if self._budget_for else self._monthly_budget

    def _ask_provider(
        self, organization_id: uuid.UUID, query: str, freshness: Freshness, page: int, budget: int
    ) -> SearchOutcome:
        def attempt(timeout: float) -> list[SearchResult]:
            budget_key = self._take_one(organization_id, budget)
            attempts.append(Attempt(self._provider.name))
            try:
                return self._provider.search(query, freshness=freshness, page=page, timeout=timeout)
            except NEVER_SENT:
                attempts.pop()
                self._redis.decr(budget_key)
                raise

        def report(use: Use) -> None:
            if self._report:
                self._report(organization_id, use)

        with reported(report) as attempts:
            results = call_provider(self._provider.name, attempt, timeout=TIMEOUT_SECONDS)
        log.info(
            "google_searched",
            organization_id=str(organization_id),
            freshness=freshness.value,
            page=page,
            results=len(results),
        )
        return SearchOutcome(results=results, searched_at=datetime.now(UTC))

    def _take_one(self, organization_id: uuid.UUID, budget: int) -> str:
        """Count one call, or refuse it. Returns the key it was counted under."""
        now = datetime.now(UTC)
        budget_key = budget_key_for(organization_id, now)
        answer = self._take(
            keys=[budget_key, f"reach:search:rate:{self._provider.name}"],
            args=[budget, self._calls_per_second, BUDGET_KEPT_SECONDS],
        )
        if answer == b"budget":
            raise SearchBudgetUsedUp(self._provider.name, budget, start_of_next_month(now))
        if answer == b"rate":
            raise SearchRateLimited(self._provider.name)
        return budget_key

    def _cached(self, key: str) -> SearchOutcome | None:
        saved = self._redis.get(key)
        if saved is None:
            return None
        try:
            outcome = SearchOutcome.model_validate_json(saved)
        except ValidationError:
            return None
        return outcome.model_copy(update={"from_cache": True})

    def _remember(self, key: str, outcome: SearchOutcome, lifetime: timedelta) -> None:
        try:
            self._redis.set(key, outcome.model_dump_json(), ex=lifetime)
        except RedisError as error:
            # The search is already paid for, so still use its answer.
            log.warning("search_not_cached", reason=type(error).__name__)


def budget_key_for(organization_id: uuid.UUID, now: datetime) -> str:
    return f"reach:search:budget:{organization_id}:{now:%Y-%m}"


def searches_used(redis: Redis, organization_id: uuid.UUID, now: datetime) -> int:
    """How many of this month's searches are paid for. Raises RedisError."""
    return int(redis.get(budget_key_for(organization_id, now)) or 0)


def cache_key(provider: str, query: str, freshness: Freshness, page: int) -> str:
    parts = json.dumps([provider, query, freshness.value, page])
    return f"reach:search:cache:{hashlib.sha256(parts.encode()).hexdigest()}"


def start_of_next_month(now: datetime) -> datetime:
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return (first + timedelta(days=32)).replace(day=1)
