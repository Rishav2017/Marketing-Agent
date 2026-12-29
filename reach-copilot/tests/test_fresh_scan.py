"""The fresh scan: which searches it pays for, what it saves, and when it starts."""

from datetime import UTC, datetime, timedelta

import pytest
from dramatiq.brokers.stub import StubBroker
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import func, select, update

from reach_copilot.discovery import fresh
from reach_copilot.discovery.fresh_models import FreshCheck
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.errors import ApiError
from reach_copilot.jobs.broker import job_middleware
from reach_copilot.jobs.job import QUEUE, JobContext, declare_jobs
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.scheduler import SCHEDULES
from reach_copilot.jobs.worker import JOBS
from reach_copilot.models import Organization, Role
from reach_copilot.notifications.models import Notification
from reach_copilot.profile.models import Competitor, Keyword, Origin, SearchQuery, Subreddit
from reach_copilot.providers import calls
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeSearch
from reach_copilot.providers.metered_search import GoogleSearch, SearchRateLimited
from reach_copilot.providers.search import Freshness
from reach_copilot.threads.models import Thread, ThreadFinding
from reach_copilot.usage.models import UsageRecord

DAY, WEEK = Freshness.DAY, Freshness.WEEK


class Search(FakeSearch):
    """Counts calls, checks that nothing is held meanwhile, and fails for chosen queries."""

    def __init__(self, engine):
        super().__init__()
        self.engine = engine
        self.calls = []
        self.errors = {}
        self.week_size = 10

    def search(self, query, **options):
        freshness = options["freshness"]
        self.calls.append((query, freshness))
        assert self.engine.pool.checkedout() == 0, "a connection is held while waiting"
        error = self.errors.get(query)
        if isinstance(error, list):
            error = error.pop(0) if error else None
        if error:
            raise error
        results = super().search(query, **options)
        return results[: self.week_size] if freshness is WEEK else results


@pytest.fixture
def waits(monkeypatch):
    recorded = []
    monkeypatch.setattr(calls.time, "sleep", recorded.append)
    return recorded


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def broker(database, redis_client):
    """A queue that knows the job. No worker takes from it."""
    broker = StubBroker(middleware=job_middleware(redis_client))
    declare_jobs(broker, database, [fresh.find_fresh_threads])
    return broker


@pytest.fixture
def google(database, session, redis_client, monkeypatch, waits):
    """`session` must have nothing open during a scan, or its connection counts as held."""
    search = Search(database)
    # It depends on today's date. test_discovery.py covers it.
    monkeypatch.setattr(fresh, "kept_for_ranking", lambda _queries, _now: 0)

    def use(budget=1000):
        metered = GoogleSearch(search, redis_client, monthly_budget=budget, calls_per_second=1000)
        monkeypatch.setattr(fresh, "google_search", lambda: metered)

    search.use = use
    use()
    return search


def add(session, organization, *texts, model=SearchQuery):
    for text in texts:
        row = model(organization_id=organization.id, origin=Origin.USER)
        row.text = text
        session.add(row)
    session.commit()


@pytest.fixture
def scan(database, session, session_for, broker, google, redis_client):
    """Runs a whole scan and returns its run and the searches it paid for."""

    def run(organization, *, cached=False):
        with session_for(organization) as own:
            run_id = fresh.start_fresh_scan(broker, own, None).id
        organization_id = str(organization.id)
        session.commit()  # Gives its connection back.
        if not cached:
            for key in redis_client.scan_iter("reach:search:cache:*"):
                redis_client.delete(key)
        google.calls.clear()
        fresh.find_fresh_threads.run(JobContext(database, broker), organization_id, str(run_id))
        return session.get(JobRun, run_id), list(google.calls)

    return run


def age(session, **times):
    """Move the times of all checks into the past."""
    session.execute(
        update(FreshCheck).values(
            {name: getattr(FreshCheck, name) - value for name, value in times.items()}
        )
    )
    session.commit()


def count(session, model):
    return session.scalar(select(func.count(model.id)))


# What is searched


def test_the_first_scan_searches_both_windows_and_saves_fresh_threads(session, first, scan):
    add(session, first, "crm tips")

    run, searched = scan(first)

    assert searched == [("crm tips", WEEK), ("crm tips", DAY)]
    assert (run.status, run.done, run.total) == ("succeeded", 1, 1)
    threads = session.scalars(select(Thread)).all()
    assert len(threads) == 10
    assert all(thread.in_fresh and not thread.in_ranking for thread in threads)
    assert all(thread.google_position is None for thread in threads)
    findings = session.scalars(select(ThreadFinding)).all()
    assert {finding.feed for finding in findings} == {"fresh"}
    assert sorted(finding.position for finding in findings) == list(range(1, 11))


def test_queries_come_from_the_confirmed_profile(session, first, scan):
    add(session, first, "CRM", model=Keyword)
    add(session, first, "Rival", model=Competitor)
    add(session, first, "paused one")
    session.execute(
        update(SearchQuery).where(SearchQuery.text == "paused one").values(active=False)
    )
    session.commit()

    _run, searched = scan(first)

    assert {query for query, _ in searched} == {
        "best CRM reddit",
        "Rival alternative reddit",
        "Rival vs",
        "switched from Rival",
    }


def test_the_week_is_paid_again_only_weekly_or_after_a_gap(session, first, scan):
    add(session, first, "crm tips")
    scan(first)
    one_day, both = [("crm tips", DAY)], [("crm tips", WEEK), ("crm tips", DAY)]

    age(session, day_checked_at=timedelta(days=1), week_checked_at=timedelta(days=1))
    assert scan(first)[1] == one_day
    age(session, day_checked_at=timedelta(days=1), week_checked_at=timedelta(days=6))
    assert scan(first)[1] == both
    age(session, day_checked_at=timedelta(days=2), week_checked_at=timedelta(days=2))
    assert scan(first)[1] == both
    assert count(session, FreshCheck) == 1


@pytest.mark.parametrize(("week_size", "windows"), [(0, [WEEK]), (5, [WEEK]), (6, [WEEK, DAY])])
def test_a_short_week_already_includes_the_day(session, first, scan, google, week_size, windows):
    add(session, first, "crm tips")
    google.week_size = week_size

    assert [freshness for _, freshness in scan(first)[1]] == windows
    # The day counts as checked, so tomorrow needs only the day.
    assert scan(first)[1] == [("crm tips", DAY)]


def test_scanning_again_soon_is_free_and_changes_nothing(session, first, scan):
    add(session, first, "crm tips")
    scan(first)
    run, searched = scan(first, cached=True)

    assert (run.status, searched) == ("succeeded", [])
    assert (count(session, Thread), count(session, ThreadFinding)) == (10, 10)


def test_a_month_costs_at_most_36_searches_per_query():
    now = start = datetime(2026, 12, 1, 5, tzinfo=UTC)
    check, searches = None, 0
    while now < start + timedelta(days=31):
        week = fresh.week_is_due(check, now)
        searches += 1 + week
        check = FreshCheck(
            day_checked_at=now, week_checked_at=now if week else check.week_checked_at
        )
        now += timedelta(days=1)
    assert searches == 36


# When searching fails


def test_a_used_up_budget_stops_the_scan_and_keeps_what_was_found(session, first, scan, google):
    add(session, first, "a query", "b query", "c query")
    google.use(budget=3)

    run, searched = scan(first)

    assert (run.status, run.error_code) == ("failed", "search_budget_used_up")
    assert "are saved" in run.error_message
    assert searched == [("a query", WEEK), ("a query", DAY), ("b query", WEEK)]
    assert count(session, Thread) == 20

    # The queries that missed out go first next time.
    google.use()
    assert [query for query, _ in scan(first)[1]] == ["b query"] * 2 + ["c query"] * 2 + ["a query"]


def test_a_rate_limit_is_waited_out(session, first, scan, google, waits):
    add(session, first, "crm tips")
    google.errors["crm tips"] = [SearchRateLimited("fake") for _ in range(4)]

    run, _searched = scan(first)

    assert (run.status, run.done) == ("succeeded", 1)
    assert fresh.RATE_LIMIT_WAITS[0] in waits


def test_one_failing_search_does_not_stop_the_others(session, first, scan, google):
    add(session, first, "a query", "b query", "c query")
    google.errors["b query"] = ProviderError("fake", "answered with status 400")

    run, _searched = scan(first)
    assert (run.status, run.done, run.total) == ("succeeded", 2, 3)

    google.errors.clear()
    assert scan(first)[1][:2] == [("b query", WEEK), ("b query", DAY)]


@pytest.mark.parametrize("queries", [["a"], ["a", "b", "c", "d", "e"]])
def test_an_outage_ends_the_scan_early(session, first, scan, google, queries):
    add(session, first, *queries)
    google.errors = dict.fromkeys(queries, ProviderError("fake", "answered with status 403"))

    run, searched = scan(first)

    assert (run.status, run.error_code) == ("failed", "search_unavailable")
    assert len(searched) == min(len(queries), 3)


# Starting


def test_only_one_scan_runs_at_a_time(session, first, session_for, broker):
    add(session, first, "crm tips")
    own = session_for(first)

    assert fresh.running_fresh_scan(own) is None
    one = fresh.start_fresh_scan(broker, own, None).id
    assert fresh.start_fresh_scan(broker, own, None).id == one
    assert fresh.running_fresh_scan(own).id == one
    assert broker.queues[QUEUE].qsize() == 1

    # A lost scan does not block the next one.
    session.execute(update(JobRun).values(deadline_at=datetime.now(UTC)))
    session.commit()
    own.rollback()
    assert fresh.running_fresh_scan(own) is None
    assert fresh.start_fresh_scan(broker, own, None).id != one


def test_a_scan_needs_something_to_search(first, session_for, broker):
    with pytest.raises(ApiError) as refused:
        fresh.start_fresh_scan(broker, session_for(first), None)
    assert (refused.value.status, refused.value.code) == (409, "nothing_to_search")


def test_the_last_scan_time_is_the_last_success(session, first, scan, session_for, google):
    add(session, first, "crm tips")
    with session_for(first) as own:
        assert fresh.last_fresh_scan_at(own) is None
    finished_at = scan(first)[0].finished_at
    google.errors["crm tips"] = ProviderError("fake", "down")
    scan(first)
    assert fresh.last_fresh_scan_at(session_for(first)) == finished_at


def test_organizations_are_scanned_apart(session, organizations, scan, session_for):
    first, second = organizations
    add(session, first, "crm tips")
    add(session, second, "tea tips")
    scan(first)

    with session_for(second) as other:
        assert count(other, Thread) == count(other, FreshCheck) == 0
        assert fresh.last_fresh_scan_at(other) is None
    _run, searched = scan(second)
    assert {query for query, _ in searched} == {"tea tips"}
    assert count(session_for(first), FreshCheck) == 1


# The daily schedule


@pytest.fixture
def daily(database, broker):
    return lambda day: fresh.start_daily_fresh_scans.run(JobContext(database, broker), day)


def test_the_daily_job_is_scheduled():
    assert {fresh.find_fresh_threads, fresh.start_daily_fresh_scans} <= set(JOBS)
    [schedule] = [one for one in SCHEDULES if one.job is fresh.start_daily_fresh_scans]
    assert (schedule.every, schedule.hour) == ("day", fresh.DAILY_HOUR)


def test_each_day_starts_one_scan_where_there_is_something_to_search(session, organizations, daily):
    first, _nothing_to_search = organizations
    paused = Organization(name="Paused")
    session.add(paused)
    session.flush()
    session.add(DiscoverySettings(organization_id=paused.id, paused=True))
    session.commit()
    add(session, first, "CRM", model=Keyword)
    add(session, paused, "crm tips")
    yesterday = (datetime.now(UTC) - timedelta(days=1)).date().isoformat()

    daily(yesterday)
    [run] = session.scalars(select(JobRun))
    assert (run.organization_id, run.kind, run.started_by) == (
        first.id,
        "find_fresh_threads",
        None,
    )

    # Repeating the job after a crash adds nothing, also when the scan is already over.
    session.execute(update(JobRun).values(status="succeeded", finished_at=datetime.now(UTC)))
    session.commit()
    daily(yesterday)
    assert count(session, JobRun) == 1

    # The next day has its own.
    session.execute(update(JobRun).values(created_at=JobRun.created_at - timedelta(days=2)))
    session.commit()
    daily(yesterday)
    assert count(session, JobRun) == 2


def test_scans_that_could_not_be_sent_are_tried_again(session, first, daily, broker, monkeypatch):
    add(session, first, "crm tips")
    enqueue = broker.enqueue

    def down(message, **options):
        raise RedisConnectionError

    yesterday = (datetime.now(UTC) - timedelta(days=1)).date().isoformat()
    monkeypatch.setattr(broker, "enqueue", down)
    with pytest.raises(RuntimeError, match="could not be sent"):
        daily(yesterday)
    monkeypatch.setattr(broker, "enqueue", enqueue)
    daily(yesterday)
    statuses = session.scalars(select(JobRun.status).order_by(JobRun.created_at)).all()
    assert statuses == ["failed", "queued"]


# Inside subreddits


def test_each_active_subreddit_is_searched_once_a_week(session, first, scan):
    add(session, first, "crm", "sales tool", model=Keyword)
    add(session, first, "saas", "startups", model=Subreddit)
    session.execute(update(Subreddit).where(Subreddit.key == "startups").values(active=False))
    session.commit()
    inside = 'site:reddit.com/r/saas (crm OR "sales tool")'

    run, searched = scan(first)
    assert run.status == "succeeded"
    # The two built from keywords look at both windows.
    assert len(searched) == 5
    assert searched[-1] == (inside, WEEK)
    found = session.scalars(select(ThreadFinding).where(ThreadFinding.query == inside)).all()
    assert len(found) == 10
    assert all(finding.feed == "fresh" for finding in found)
    assert session.scalars(select(Thread.google_position).distinct()).all() == [None]

    age(session, day_checked_at=timedelta(days=5), week_checked_at=timedelta(days=5))
    assert inside not in dict(scan(first)[1])
    age(session, day_checked_at=timedelta(days=2), week_checked_at=timedelta(days=2))
    assert (inside, WEEK) in scan(first)[1]

    # Pausing or removing the subreddit ends its search.
    session.execute(update(Subreddit).values(active=False))
    session.commit()
    age(session, day_checked_at=timedelta(days=8), week_checked_at=timedelta(days=8))
    assert inside not in dict(scan(first)[1])


def test_searches_inside_subreddits_share_the_budget(session, first, scan, google, monkeypatch):
    add(session, first, "crm", model=Keyword)
    add(session, first, "aa", "bb", "cc", model=Subreddit)
    kept = []
    monkeypatch.setattr(fresh, "kept_for_ranking", lambda queries, _now: kept.append(queries) or 1)
    google.use(budget=5)

    run, searched = scan(first)

    assert (run.error_code, len(searched)) == ("search_budget_used_up", 4)
    assert kept == [1]  # The ranking scan runs none of them.


def test_subreddits_of_another_organization_are_not_searched(session, organizations, scan):
    first, second = organizations
    add(session, first, "crm", model=Keyword)
    add(session, second, "saas", model=Subreddit)
    assert {query for query, _ in scan(first)[1]} == {"best crm reddit"}


# Telling people that Google is down


def test_an_outage_is_told_once(session, organizations, client_for, scan, google):
    first, second = organizations
    client_for(first, Role.OWNER)
    client_for(first, Role.REVIEWER)
    client_for(second, Role.OWNER)
    add(session, first, "crm tips")

    def told():
        session.rollback()
        return session.scalars(select(Notification).order_by(Notification.created_at)).all()

    google.errors["crm tips"] = ProviderError("fake", "answered with status 503: secret")
    scan(first)
    scan(first)
    [message] = told()
    assert (message.organization_id, message.kind) == (first.id, "integration_failed")
    assert message.payload == {"service": "google_search"}

    # It worked again in between, so this is another outage.
    session.add(
        UsageRecord(
            organization_id=first.id,
            operation="search",
            model="fake",
            quantity=1,
            succeeded=True,
        )
    )
    session.commit()
    scan(first)
    scan(first)
    assert len(told()) == 2


def test_our_own_limits_are_no_outage(session, first, client_for, scan, google):
    client_for(first, Role.OWNER)
    add(session, first, "crm tips")
    google.errors["crm tips"] = SearchRateLimited("fake")
    assert scan(first)[0].error_code == "search_unavailable"
    google.errors.clear()
    google.use(budget=0)
    assert scan(first)[0].error_code == "search_budget_used_up"
    assert count(session, Notification) == 0
