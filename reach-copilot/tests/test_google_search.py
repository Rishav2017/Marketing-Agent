import json
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import httpx2
import pytest
from pydantic import SecretStr, ValidationError
from redis.exceptions import ConnectionError as RedisConnectionError

from reach_copilot.providers import calls
from reach_copilot.providers.build import build_google_search, build_search
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeSearch
from reach_copilot.providers.metered_search import (
    GoogleSearch,
    SearchBudgetUsedUp,
    SearchRateLimited,
    start_of_next_month,
)
from reach_copilot.providers.search import Freshness
from reach_copilot.providers.serper import SerperSearch, read_date
from reach_copilot.settings import Settings

FIRST, SECOND = uuid.uuid4(), uuid.uuid4()
THREAD = {
    "title": "Best CRM?",
    "link": "https://www.reddit.com/r/crm/comments/abc/best_crm/",
    "snippet": "We tried five.",
    "date": "3 days ago",
    "position": 1,
}


@pytest.fixture
def waits(monkeypatch):
    recorded = []
    monkeypatch.setattr(calls.time, "sleep", recorded.append)
    return recorded


class CountingSearch(FakeSearch):
    """A fake that counts calls and can fail first."""

    def __init__(self, *failures):
        super().__init__()
        self.failures = list(failures)
        self.calls = []

    def search(self, query, **options):
        self.calls.append((query, options["freshness"], options["page"]))
        if self.failures:
            raise self.failures.pop(0)
        return super().search(query, **options)


@pytest.fixture
def google(redis_client):
    def build(provider, budget=100, per_second=1000):
        return GoogleSearch(
            provider, redis_client, monthly_budget=budget, calls_per_second=per_second
        )

    return build


def serper(answer, status=200, requests=None):
    def handle(request):
        if requests is not None:
            requests.append(request)
        if isinstance(answer, Exception):
            raise answer
        content = answer if isinstance(answer, bytes) else json.dumps(answer).encode()
        return httpx2.Response(status, content=content)

    return SerperSearch(SecretStr("secret-key"), transport=httpx2.MockTransport(handle))


# The Serper client


@pytest.mark.parametrize(
    ("freshness", "time_filter"),
    [(Freshness.ANY, None), (Freshness.DAY, "qdr:d"), (Freshness.WEEK, "qdr:w")],
)
def test_serper_is_asked_for_the_exact_query_page_and_window(freshness, time_filter):
    requests = []
    provider = serper({"organic": [THREAD]}, requests=requests)
    results = provider.search("site:reddit.com crm", freshness=freshness, page=2, timeout=4)

    [request] = requests
    body = json.loads(request.content)
    assert str(request.url) == "https://google.serper.dev/search"
    assert request.headers["X-API-KEY"] == "secret-key"
    assert (body["q"], body["page"], body.get("tbs")) == ("site:reddit.com crm", 2, time_filter)
    assert set(request.extensions["timeout"].values()) == {4}
    assert results[0].position == 11


def test_serper_results_are_read_and_cleaned():
    messy = THREAD | {"title": " Best\u202e\n CRM\x00 ", "snippet": "x" * 5000}
    [result] = serper({"organic": [messy]}).search("crm")

    assert result.title == "Best CRM"
    assert len(result.snippet) == 1000
    assert result.url == THREAD["link"]
    age = datetime.now(UTC) - result.published_at
    assert timedelta(days=3) <= age < timedelta(days=3, minutes=1)


@pytest.mark.parametrize(
    "bad",
    [
        None,
        "text",
        {"title": "No link"},
        THREAD | {"title": " "},
        THREAD | {"title": 5},
        THREAD | {"link": "javascript:alert(1)"},
        THREAD | {"link": "https://user:pass@reddit.com/"},
        THREAD | {"link": "https://reddit.com/a b"},
        THREAD | {"link": "https://[broken/"},
        THREAD | {"link": "https://reddit.com/" + "a" * 3000},
    ],
)
def test_a_bad_result_is_skipped_and_the_others_keep_their_positions(bad):
    results = serper({"organic": [THREAD, bad, THREAD | {"snippet": None}]}).search("crm")
    assert [result.position for result in results] == [1, 3]
    assert results[1].snippet == ""

    with pytest.raises(ProviderError, match="no valid results"):
        serper({"organic": [bad]}).search("crm")


def test_no_results_differs_from_a_broken_answer():
    assert serper({"organic": []}).search("crm") == []
    for broken in (b"<html>", {}, {"organic": "text"}, b"[" * 100_000):
        with pytest.raises(ProviderError, match="not valid") as error:
            serper(broken).search("crm")
        assert not error.value.retryable
    with pytest.raises(ProviderError, match="too large"):
        serper(b" " * 2_000_001).search("crm")


def test_dates_google_shows():
    now = datetime(2026, 12, 28, 12, tzinfo=UTC)
    assert read_date("5 hours ago", now) == now - timedelta(hours=5)
    assert read_date("1 week ago", now) == now - timedelta(days=7)
    assert read_date("Dec 20, 2026", now) == datetime(2026, 12, 20, tzinfo=UTC)
    for unknown in (None, "", "soon", "Dec 20, 2099", "9999 years ago"):
        assert read_date(unknown, now) is None


@pytest.mark.parametrize(
    ("answer", "status", "retryable", "tries"),
    [
        ({}, 400, False, 1),
        ({}, 403, False, 1),
        ({}, 302, False, 1),
        ({}, 429, True, 3),
        ({}, 500, True, 3),
        (httpx2.ReadTimeout("slow"), 200, True, 3),
    ],
)
def test_serper_failures_are_typed_and_hide_the_key(
    google, waits, answer, status, retryable, tries
):
    requests = []
    search = google(serper(answer, status, requests))

    with pytest.raises(ProviderError) as error:
        search.search(FIRST, "crm")

    assert error.value.retryable is retryable
    assert len(requests) == tries
    assert "secret-key" not in str(error.value)


# Cache


def test_equal_searches_are_paid_for_once(google):
    provider = CountingSearch()
    search = google(provider)

    first = search.search(FIRST, "best crm")
    again = search.search(SECOND, "  best   crm ")

    assert len(provider.calls) == 1
    assert (first.from_cache, again.from_cache) == (False, True)
    assert again.results == first.results and again.searched_at == first.searched_at


def test_freshness_page_query_and_provider_are_cached_apart(google):
    provider = CountingSearch()
    search = google(provider)
    search.search(FIRST, "crm")
    search.search(FIRST, "crm", Freshness.DAY)
    search.search(FIRST, "crm", Freshness.WEEK)
    search.search(FIRST, "crm", page=2)
    search.search(FIRST, "other")
    assert len(provider.calls) == 5

    real = google(serper({"organic": [THREAD]})).search(FIRST, "crm")
    assert not real.from_cache


def test_the_cache_expires_and_names_neither_organization_nor_query(google, redis_client):
    search = google(serper({"organic": [THREAD]}))
    lifetimes = {}
    for freshness in Freshness:
        search.search(FIRST, "private wording", freshness)
        for key in redis_client.keys("reach:search:cache:*"):
            lifetimes.setdefault(key, (freshness, redis_client.ttl(key)))
            assert b"private" not in key + redis_client.get(key)
            assert str(FIRST).encode() not in key + redis_client.get(key)

    hours = {freshness: round(seconds / 3600) for freshness, seconds in lifetimes.values()}
    assert hours == {Freshness.ANY: 24, Freshness.WEEK: 12, Freshness.DAY: 6}


def test_equal_searches_at_the_same_moment_are_paid_for_once(google):
    provider = CountingSearch()
    search = google(provider)

    with ThreadPoolExecutor(8) as pool:
        outcomes = list(pool.map(lambda _: search.search(FIRST, "crm"), range(8)))

    assert len(provider.calls) == 1
    assert sum(not outcome.from_cache for outcome in outcomes) == 1


def test_a_damaged_cache_entry_is_searched_again(google, redis_client):
    search = google(CountingSearch())
    search.search(FIRST, "crm")
    [key] = redis_client.keys("reach:search:cache:*")
    redis_client.set(key, "not json")

    assert not search.search(FIRST, "crm").from_cache


# Budget and rate limit


def test_the_budget_belongs_to_one_organization_and_spares_cached_answers(google):
    provider = CountingSearch()
    search = google(provider, budget=2)
    search.search(FIRST, "one")
    search.search(FIRST, "two")

    with pytest.raises(SearchBudgetUsedUp) as error:
        search.search(FIRST, "three")

    assert error.value.limit == 2 and not error.value.retryable
    assert error.value.resets_at == start_of_next_month(datetime.now(UTC))
    assert len(provider.calls) == 2
    assert search.search(FIRST, "one").from_cache
    assert not search.search(SECOND, "three").from_cache
    assert not search.search(FIRST, "four", monthly_budget=3).from_cache


def test_parallel_searches_cannot_pass_the_budget(google):
    provider = CountingSearch()
    search = google(provider, budget=5)

    def attempt(number):
        try:
            return search.search(FIRST, f"query {number}")
        except SearchBudgetUsedUp:
            return None

    with ThreadPoolExecutor(8) as pool:
        outcomes = list(pool.map(attempt, range(20)))

    assert len(provider.calls) == 5
    assert sum(outcome is not None for outcome in outcomes) == 5


def test_only_calls_that_may_have_arrived_are_counted(google, waits, redis_client):
    unsent = CountingSearch(httpx2.ConnectError("down"), httpx2.ConnectTimeout("down"))
    google(unsent).search(FIRST, "one")
    [key] = redis_client.keys("reach:search:budget:*")
    assert redis_client.get(key) == b"1"

    google(CountingSearch(httpx2.ReadTimeout("slow"))).search(FIRST, "two")
    assert redis_client.get(key) == b"3"
    assert redis_client.ttl(key) > 31 * 24 * 60 * 60


def test_the_rate_limit_is_shared_and_costs_no_budget(google, waits, redis_client):
    provider = CountingSearch()
    search = google(provider, per_second=1)
    redis_client.set("reach:search:rate:fake", 1)  # stays full

    with pytest.raises(SearchRateLimited) as error:
        search.search(FIRST, "crm")

    assert error.value.retryable and len(waits) == 2
    assert not provider.calls and not redis_client.keys("reach:search:budget:*")

    redis_client.delete("reach:search:rate:fake")
    search.search(SECOND, "crm")
    assert 0 < redis_client.pttl("reach:search:rate:fake") <= 1000


def test_nothing_is_spent_while_redis_is_down(google, redis_client, monkeypatch):
    provider = CountingSearch()
    search = google(provider)

    def fail(*args, **options):
        raise RedisConnectionError("down")

    with monkeypatch.context() as patch:
        patch.setattr(redis_client, "get", fail)
        with pytest.raises(ProviderError, match="unavailable") as error:
            search.search(FIRST, "crm")
    assert error.value.retryable and not provider.calls


def test_the_budget_month_ends_in_december_too():
    december = datetime(2026, 12, 31, 23, 59, tzinfo=UTC)
    assert start_of_next_month(december) == datetime(2027, 1, 1, tzinfo=UTC)


@pytest.mark.parametrize("query", ["", "  ", "x" * 501])
def test_unusable_queries_are_refused(google, query):
    with pytest.raises(ValueError):
        google(CountingSearch()).search(FIRST, query)


# Settings


@pytest.mark.parametrize("key", [None, "", " "])
def test_serper_needs_a_key(key):
    with pytest.raises(ValidationError, match="REACH_SERPER_API_KEY"):
        Settings(search_provider="serper", serper_api_key=key)


def test_settings_choose_the_provider_and_limits(redis_client):
    settings = Settings(search_provider="serper", serper_api_key="secret-key")
    assert isinstance(build_search(settings), SerperSearch)
    assert "secret-key" not in repr(settings)

    search = build_google_search(Settings(search_monthly_budget=0), redis_client)
    with pytest.raises(SearchBudgetUsedUp):
        search.search(FIRST, "crm")


@pytest.mark.skipif("TEST_SERPER_API_KEY" not in os.environ, reason="needs a real key")
@pytest.mark.parametrize("freshness", [Freshness.ANY, Freshness.WEEK])
def test_real_serper_answers(google, freshness):
    provider = SerperSearch(SecretStr(os.environ["TEST_SERPER_API_KEY"]))
    outcome = google(provider).search(FIRST, "site:reddit.com best crm", freshness)

    assert outcome.results
    assert all("reddit.com/" in result.url for result in outcome.results)
