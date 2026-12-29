"""The controls of discovery, and the searches fresh scans leave for the ranking scan."""

from datetime import UTC, datetime, timedelta

import pytest
from dramatiq.brokers.stub import StubBroker
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import func, select, update

from reach_copilot.audit.actions import Action
from reach_copilot.audit.models import AuditLog
from reach_copilot.discovery import fresh
from reach_copilot.discovery.budget import kept_for_ranking
from reach_copilot.discovery.models import DiscoverySettings, RankingSearch
from reach_copilot.discovery.ranking import scan_rankings, start_weekly_ranking_scans
from reach_copilot.jobs.job import QUEUE, JobContext, declare_jobs
from reach_copilot.jobs.models import JobRun
from reach_copilot.models import Role
from reach_copilot.profile.models import Origin, SearchQuery
from reach_copilot.providers.fakes import FakeSearch
from reach_copilot.providers.metered_search import GoogleSearch, budget_key_for

JOB_NAMES = {"ranking": "scan_rankings", "fresh": "find_fresh_threads"}


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/discovery{rest}"


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def owner(client_for, first):
    return client_for(first, Role.OWNER)


@pytest.fixture
def broker(app, database):
    """The app's queue. No worker takes from it."""
    broker = StubBroker()
    declare_jobs(broker, database, [scan_rankings, fresh.find_fresh_threads])
    app.state.broker = broker
    return broker


@pytest.fixture
def add(session):
    def add(organization, *texts):
        for text in texts:
            row = SearchQuery(organization_id=organization.id, origin=Origin.USER)
            row.text = text
            session.add(row)
        session.commit()

    return add


def state(client, organization):
    response = client.get(path(organization))
    assert response.status_code == 200, response.text
    return response.json()


def pause(client, organization, paused=True):
    return client.patch(path(organization), json={"paused": paused})


def refused(response):
    return response.status_code, response.json()["error"]["code"]


def audited(session):
    return session.scalars(select(AuditLog.action).order_by(AuditLog.number)).all()


# State


def test_a_new_organization_has_not_scanned_yet(owner, first):
    now = datetime.now(UTC)
    never = {"can_search": True, "last_scan_at": None, "running": None, "last_run": None}

    found = state(owner, first)

    assert (found["paused"], found["searches"]) == (False, 0)
    assert found["ranking"] == found["fresh"] == never
    budget = found["budget"]
    assert (budget["monthly"], budget["left"], budget["kept_for_ranking"]) == (2000, 2000, 0)
    assert datetime.fromisoformat(budget["resets_at"]) > now


def test_the_state_shows_the_last_scans_and_the_searches_left(
    owner, first, add, session, redis_client
):
    now = datetime.now(UTC)
    add(first, "crm tips", "crm help")
    session.add(RankingSearch(organization_id=first.id, query_key="crm tips", last_checked_at=now))
    session.add(
        JobRun(
            organization_id=first.id,
            kind="find_fresh_threads",
            status="failed",
            error_code="search_unavailable",
            error_message="Google search is not answering.",
            deadline_at=now,
            finished_at=now,
        )
    )
    session.commit()
    redis_client.set(budget_key_for(first.id, now), 1995)

    found = state(owner, first)

    assert datetime.fromisoformat(found["ranking"]["last_scan_at"]) == now
    assert found["ranking"]["last_run"] is None
    # A failed scan is shown, but is not the last successful one.
    assert found["fresh"]["last_scan_at"] is None
    assert found["fresh"]["last_run"]["error"]["code"] == "search_unavailable"
    assert found["searches"] == 2
    assert found["budget"]["left"] == 5
    assert found["budget"]["kept_for_ranking"] == kept_for_ranking(2, now)


def test_the_plan_sets_the_budget(owner, first, limits):
    limits(searches=50)
    budget = state(owner, first)["budget"]
    assert (budget["monthly"], budget["left"]) == (50, 50)


def test_the_state_is_shown_while_searches_cannot_be_counted(owner, first, app, monkeypatch):
    def down(*_args):
        raise RedisConnectionError

    monkeypatch.setattr(app.state.limits_redis, "get", down)
    assert state(owner, first)["budget"]["left"] is None


# Pausing


def test_pausing_stops_every_new_scan_until_resumed(owner, first, add, broker, database, session):
    add(first, "crm tips")
    context = JobContext(database, broker)
    yesterday = datetime.now(UTC) - timedelta(days=1)

    assert pause(owner, first).json()["paused"] is True
    assert state(owner, first)["paused"] is True
    start_weekly_ranking_scans.run(context, f"{yesterday:%G-W%V}")
    fresh.start_daily_fresh_scans.run(context, f"{yesterday:%Y-%m-%d}")
    for kind in JOB_NAMES:
        assert refused(owner.post(path(first, f"/scans/{kind}"))) == (409, "discovery_paused")
    assert session.scalar(select(func.count(JobRun.id))) == 0

    assert pause(owner, first, False).json()["paused"] is False
    assert owner.post(path(first, "/scans/fresh")).status_code == 202


def test_pausing_twice_is_recorded_once(owner, first, session):
    for paused in (False, True, True, False):
        assert pause(owner, first, paused).status_code == 200

    assert audited(session) == [Action.DISCOVERY_PAUSED, Action.DISCOVERY_RESUMED]
    assert session.scalar(select(func.count(DiscoverySettings.id))) == 1


# Scanning by hand


@pytest.mark.parametrize("kind", JOB_NAMES)
def test_a_scan_starts_once_and_can_be_followed(owner, first, add, broker, session, kind):
    add(first, "crm tips")

    started = owner.post(path(first, f"/scans/{kind}"))

    assert started.status_code == 202, started.text
    run = started.json()
    assert (run["kind"], run["status"]) == (JOB_NAMES[kind], "queued")
    assert run["started_by"] == str(owner.user_id)
    assert state(owner, first)[kind]["running"]["id"] == run["id"]
    assert refused(owner.post(path(first, f"/scans/{kind}"))) == (409, "already_running")
    assert broker.queues[QUEUE].qsize() == 1
    [entry] = session.scalars(select(AuditLog))
    assert (entry.action, entry.details) == (Action.SCAN_STARTED, {"kind": kind})

    # The other kind is a scan of its own.
    other = next(name for name in JOB_NAMES if name != kind)
    assert state(owner, first)[other]["running"] is None
    assert owner.post(path(first, f"/scans/{other}")).status_code == 202


@pytest.mark.parametrize("kind", JOB_NAMES)
def test_a_lost_scan_does_not_block_the_next(owner, first, add, broker, session, kind):
    add(first, "crm tips")
    owner.post(path(first, f"/scans/{kind}"))
    session.execute(update(JobRun).values(deadline_at=datetime.now(UTC)))
    session.commit()

    found = state(owner, first)[kind]
    assert (found["running"], found["last_run"]["status"]) == (None, "failed")
    assert owner.post(path(first, f"/scans/{kind}")).status_code == 202


@pytest.mark.parametrize("kind", JOB_NAMES)
def test_a_scan_needs_something_to_search(owner, first, broker, session, kind):
    refusal = refused(owner.post(path(first, f"/scans/{kind}")))

    assert refusal == (409, "nothing_to_search")
    assert audited(session) == []


# Sharing the budget


@pytest.mark.parametrize(
    ("day", "mondays"),
    # The Mondays of December 2026 are the 7th, 14th, 21st and 28th.
    [("2026-12-01", 4), ("2026-12-07", 4), ("2026-12-08", 3), ("2026-12-28", 1), ("2026-12-29", 0)],
)
def test_each_monday_left_in_the_month_keeps_one_search_per_query(day, mondays):
    now = datetime.fromisoformat(day).replace(hour=5, tzinfo=UTC)
    assert kept_for_ranking(10, now) == 10 * mondays


def test_a_fresh_scan_leaves_the_searches_of_the_ranking_scan(
    first, add, broker, database, session, session_for, redis_client, monkeypatch
):
    google = GoogleSearch(FakeSearch(), redis_client, monthly_budget=10, calls_per_second=1000)
    monkeypatch.setattr(fresh, "google_search", lambda: google)
    monkeypatch.setattr(fresh, "kept_for_ranking", lambda queries, _now: queries * 2)
    add(first, "a query", "b query", "c query")
    with session_for(first) as own:
        run_id = fresh.start_fresh_scan(broker, own, None).id
    organization_id = first.id
    session.commit()

    fresh.find_fresh_threads.run(JobContext(database, broker), str(organization_id), str(run_id))

    run = session.get(JobRun, run_id)
    assert (run.status, run.error_code) == ("failed", "search_budget_used_up")
    # 10 in the month, less 2 for each of the 3 queries.
    assert int(redis_client.get(budget_key_for(organization_id, datetime.now(UTC)))) == 4
    # The ranking scan can still use the rest.
    for query in ("a query", "b query", "c query"):
        google.search(organization_id, query)


# Who may do what


@pytest.mark.parametrize("role", Role)
def test_roles(client_for, first, add, broker, role):
    add(first, "crm tips")
    client = client_for(first, role)
    manages = role in {Role.OWNER, Role.RESEARCHER}

    assert client.get(path(first)).status_code == (403 if role == Role.ANALYST else 200)
    assert pause(client, first, False).status_code == (200 if manages else 403)
    started = client.post(path(first, "/scans/ranking"))
    assert started.status_code == (202 if manages else 403)


def test_another_organization_is_out_of_reach(client_for, owner, organizations, add, broker):
    first, second = organizations
    add(first, "crm tips")
    owner.post(path(first, "/scans/fresh"))
    pause(owner, first)
    stranger = client_for(second, Role.OWNER)

    assert stranger.get(path(first)).status_code == 404
    assert pause(stranger, first, False).status_code == 404
    assert stranger.post(path(first, "/scans/fresh")).status_code == 404
    own = state(stranger, second)
    assert (own["paused"], own["searches"], own["fresh"]["running"]) == (False, 0, None)
    assert state(owner, first)["paused"] is True


def test_searches_inside_subreddits_are_shown_and_end_with_the_subreddit(
    client_for, owner, organizations, session
):
    first, second = organizations
    lists = f"/api/v1/organizations/{first.id}"
    assert owner.post(f"{lists}/keywords", json={"items": ["crm"]}).status_code == 201
    added = owner.post(f"{lists}/subreddits", json={"items": ["r/SaaS"]}).json()["added"]

    found = state(owner, first)
    assert found["subreddit_searches"] == [
        {"subreddit": "saas", "query": "site:reddit.com/r/saas (crm)"}
    ]
    assert found["searches"] == 1
    assert state(client_for(second, Role.OWNER), second)["subreddit_searches"] == []

    address = f"{lists}/subreddits/{added[0]['id']}"
    assert owner.patch(address, json={"active": False}).status_code == 200
    assert state(owner, first)["subreddit_searches"] == []
    owner.patch(address, json={"active": True})
    assert len(state(owner, first)["subreddit_searches"]) == 1
    owner.delete(address)
    assert state(owner, first)["subreddit_searches"] == []
