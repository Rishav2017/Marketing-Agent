"""The ranking scan, with a scripted search service behind the real cache and budget."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from dramatiq import Message
from dramatiq.brokers.stub import StubBroker
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from reach_copilot.discovery import ranking
from reach_copilot.discovery.models import DiscoverySettings, RankingSearch
from reach_copilot.discovery.ranking import (
    last_ranking_check,
    running_ranking_scan,
    save_ranking,
    scan_rankings,
    start_ranking_scan,
    start_weekly_ranking_scans,
)
from reach_copilot.discovery.searches import list_searches, organization_searches, ranking_searches
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import MAX_RETRIES, QUEUE, JobContext
from reach_copilot.jobs.models import JobRun
from reach_copilot.models import Organization, OrganizationMember, Poster, Role, User
from reach_copilot.notifications.models import Notification
from reach_copilot.profile.models import (
    Competitor,
    Keyword,
    Origin,
    RemovedSearchQuery,
    SearchQuery,
    Subreddit,
)
from reach_copilot.providers import calls
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeSearch
from reach_copilot.providers.metered_search import GoogleSearch, SearchOutcome, SearchRateLimited
from reach_copilot.providers.search import SearchResult
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.tenancy import organization_session
from reach_copilot.threads.models import SearchFeed, Thread, ThreadFinding, ThreadPositionCheck
from reach_copilot.threads.service import save_results

NOW = datetime.now(UTC).replace(microsecond=0)
WEEK = timedelta(days=7)


def results(*posts):
    """One result for each post, from position 1. None is a page that is not a thread."""
    return [
        SearchResult(
            position=position,
            title=f"Title {post}",
            url=f"https://www.reddit.com/r/saas/comments/{post}/title/"
            if post
            else "https://example.com/",
            snippet="A snippet",
        )
        for position, post in enumerate(posts, 1)
    ]


class ScriptedSearch:
    """Answers from a table of queries. An exception in it is raised."""

    name = "scripted"

    def __init__(self):
        self.answers = {}
        self.asked = []
        self.during = lambda: None

    def search(self, query, **_options):
        self.asked.append(query)
        self.during()
        answer = self.answers.get(query, [])
        if isinstance(answer, BaseException):
            raise answer
        return FakeSearch(answer).search(query)


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def broker():
    broker = StubBroker()
    broker.declare_queue(QUEUE)
    return broker


@pytest.fixture
def google(monkeypatch, redis_client):
    provider = ScriptedSearch()
    provider.metered = GoogleSearch(
        provider, redis_client, monthly_budget=100, calls_per_second=1000
    )
    monkeypatch.setattr(ranking, "google_search", lambda: provider.metered)
    monkeypatch.setattr(calls.time, "sleep", lambda _seconds: None)
    return provider


@pytest.fixture
def add(session, first):
    def add(*texts, model=SearchQuery, organization=first, **values):
        for text in texts:
            row = model(organization_id=organization.id, origin=Origin.USER, **values)
            row.text = text
            session.add(row)
        session.commit()

    return add


@pytest.fixture
def scan(database, session, first, broker):
    """Runs one attempt and returns the run. A run can be given, to try it again."""

    def scan(run_id=None, organization=first):
        organization_id = organization.id
        session.commit()  # Gives the test's own connection back.
        if run_id is None:
            with organization_session(database, organization_id) as opened:
                run_id = start_ranking_scan(broker, opened, None).id
        try:
            scan_rankings.run(JobContext(database, broker), str(organization_id), str(run_id))
        except ranking.SearchesUnfinished:
            pass
        session.expire_all()
        return session.get(JobRun, run_id)

    return scan


@pytest.fixture
def check(session_for, first):
    """Saves one answer from Google, as the scan does."""

    def check(*posts, query="best crm", at=NOW, organization=first):
        session = session_for(organization)
        save_ranking(session, query, SearchOutcome(results=results(*posts), searched_at=at))
        session.commit()

    return check


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/threads{rest}"


def listed(client, organization, **params):
    response = client.get(path(organization), params=params)
    assert response.status_code == 200, response.text
    return {item["title"].removeprefix("Title "): item for item in response.json()["items"]}


def history(client, organization, post):
    thread = listed(client, organization)[post]
    found_by = client.get(path(organization, f"/{thread['id']}")).json()["found_by"]
    return {
        finding["query"]: [entry["position"] for entry in finding["position_history"]]
        for finding in found_by
    }


# What an organization searches for


def test_searches_are_the_queries_and_those_built_from_terms():
    assert list_searches(["best  CRM reddit", "crm help"], ["crm", "erp"], ["Rival"]) == [
        "best  CRM reddit",
        "crm help",
        "best erp reddit",
        "Rival alternative reddit",
        "Rival vs",
        "switched from Rival",
    ]
    assert list_searches([], ["crm", "erp"], [], {"best crm reddit"}) == ["best erp reddit"]
    assert list_searches([], [], []) == []


def test_paused_and_removed_items_are_not_searched(session, session_for, organizations, add):
    first, second = organizations
    add("crm help")
    add("best crm reddit", "old", active=False)
    add("crm", "erp", "sales tool", model=Keyword)
    add("hr", model=Keyword, active=False)
    add("theirs", organization=second)
    session.add(RemovedSearchQuery(organization_id=first.id, key="best erp reddit"))
    session.commit()

    assert organization_searches(session_for(first)) == ["crm help", "best sales tool reddit"]


# Scanning


def test_a_scan_saves_threads_and_reports_progress(
    google, add, scan, client_for, first, session_for
):
    add("one", "two")
    google.answers = {"one": results("a1", None, "a2"), "two": results("a2")}

    run = scan()

    assert (run.status, run.step, run.done, run.total) == ("succeeded", "searching_google", 1, 2)
    owner = client_for(first, Role.OWNER)
    threads = listed(owner, first)
    assert {post: item["google_position"] for post, item in threads.items()} == {"a1": 1, "a2": 1}
    assert history(owner, first, "a2") == {"one": [3], "two": [1]}
    assert last_ranking_check(session_for(first)) > NOW - timedelta(minutes=1)
    assert running_ranking_scan(session_for(first)) is None


def test_no_connection_is_held_while_google_is_asked(google, add, scan, engine):
    add("one", "two")
    google.answers = {"one": results("a1"), "two": results("a2")}
    in_use = []
    google.during = lambda: in_use.append(engine.pool.checkedout())
    run = scan()

    assert run.status == "succeeded"
    assert in_use == [0, 0]


def test_scanning_again_the_same_day_changes_and_costs_nothing(
    google, add, scan, session, client_for, first
):
    add("one")
    google.answers = {"one": results("a1")}
    scan()
    owner = client_for(first, Role.OWNER)
    before = listed(owner, first)

    assert scan().status == "succeeded"

    assert google.asked == ["one"]
    assert listed(owner, first) == before
    assert session.scalar(select(func.count(ThreadPositionCheck.id))) == 1


def test_a_failed_search_is_not_a_lost_position_and_the_rest_continues(
    google, add, scan, check, client_for, first
):
    add("one", "two")
    check("a1", query="one", at=NOW - WEEK)
    google.answers = {"one": SearchRateLimited("scripted"), "two": results("a2")}

    run = scan()

    owner = client_for(first, Role.OWNER)
    assert run.status == "queued"  # The queue tries again.
    assert listed(owner, first)["a1"]["google_position"] == 1
    assert history(owner, first, "a1") == {"one": [1]}
    assert "a2" in listed(owner, first)

    google.asked.clear()
    google.answers["one"] = results("a3")
    assert scan(run.id).status == "succeeded"
    assert google.asked == ["one"]
    assert history(owner, first, "a1") == {"one": [1, None]}


def test_a_scan_gives_up_with_a_reason(google, add, scan, session):
    add(*"abcdefgh")
    google.answers = dict.fromkeys("abcdefgh", ProviderError("scripted", "down", retryable=True))
    run = scan()
    assert (run.status, len(google.asked)) == ("queued", 3 * ranking.MAX_FAILURES_IN_A_ROW)
    run.attempts = MAX_RETRIES
    session.commit()

    run = scan(run.id)

    assert (run.status, run.error_code) == ("failed", "searches_failed")


def test_a_refused_search_is_not_repeated(google, add, scan):
    add("one", "two")
    google.answers = {"one": ProviderError("scripted", "refused"), "two": results("a2")}

    assert scan().error_code == "searches_failed"
    assert google.asked == ["one", "two"]


def test_a_used_up_budget_stops_the_scan_and_the_next_one_goes_on_from_there(
    google, add, scan, redis_client, client_for, first
):
    add("one", "three", "two")
    google.answers = {name: results(f"{name}1") for name in ("one", "two", "three")}
    google.metered._monthly_budget = 2

    run = scan()

    assert (run.status, run.error_code) == ("failed", "search_budget_used_up")
    owner = client_for(first, Role.OWNER)
    assert set(listed(owner, first)) == {"one1", "three1"}
    google.metered._monthly_budget = 3
    assert scan().status == "succeeded"
    assert google.asked == ["one", "three", "two"]


# Positions over time


def test_a_thread_that_leaves_the_first_page_loses_its_position(check, client_for, first):
    check("a1", "a2", at=NOW - 2 * WEEK)
    check("a2", at=NOW - WEEK)
    check("a2", "a1", at=NOW)
    owner = client_for(first, Role.OWNER)
    assert history(owner, first, "a1") == {"best crm": [1, None, 2]}

    check(at=NOW + timedelta(hours=1))
    thread = listed(owner, first)["a1"]
    assert thread["google_position"] is None
    checked = datetime.fromisoformat(thread["google_position_checked_at"])
    assert checked == NOW + timedelta(hours=1)


def test_another_search_keeps_the_position(check, client_for, first):
    check("a1", query="one", at=NOW - WEEK)
    check("a2", "a1", query="two", at=NOW - WEEK)
    check(query="one")

    assert listed(client_for(first, Role.OWNER), first)["a1"]["google_position"] == 2


def test_the_list_says_where_a_thread_was_before(check, client_for, first):
    def places():
        return {
            post: (item["previous_google_position"], item["google_position"])
            for post, item in listed(client_for(first, Role.OWNER), first).items()
        }

    check("a1", "a2", "a3", at=NOW - WEEK)
    assert places() == {"a1": (None, 1), "a2": (None, 2), "a3": (None, 3)}

    check("a2", "a1", "a4")
    assert places() == {"a1": (1, 2), "a2": (2, 1), "a3": (3, None), "a4": (None, 3)}

    # Each search counts with its own check before, and the best of those is shown.
    check(None, None, None, "a1", query="other", at=NOW)
    assert places()["a1"] == (1, 2)
    check("a2", query="other", at=NOW + WEEK)
    assert places()["a1"] == (1, 2)


def test_an_older_answer_is_ignored(check, client_for, first):
    check("a1")
    check("a2", at=NOW - WEEK)

    owner = client_for(first, Role.OWNER)
    assert set(listed(owner, first)) == {"a1"}
    assert history(owner, first, "a1") == {"best crm": [1]}


def test_results_after_the_first_page_do_not_count(check, client_for, first):
    check(*[None] * 10, "a1")
    assert listed(client_for(first, Role.OWNER), first) == {}


def test_threads_that_enter_the_top_ten_are_flagged(check, client_for, first):
    owner = client_for(first, Role.OWNER)
    check("a1", at=NOW - 2 * WEEK)
    check(None, query="empty", at=NOW - 2 * WEEK)
    assert listed(owner, first, entered_top_ten_within_days=30) == {}

    check("a1", "a2", at=NOW - WEEK)
    check("a3", query="empty", at=NOW)

    flagged = listed(owner, first, entered_top_ten_within_days=30)
    assert {post: item["entered_top_ten_query"] for post, item in flagged.items()} == {
        "a2": "best crm",
        "a3": "empty",
    }
    assert datetime.fromisoformat(flagged["a2"]["entered_top_ten_at"]) == NOW - WEEK
    assert set(listed(owner, first, entered_top_ten_within_days=3)) == {"a3"}
    bad = owner.get(path(first), params={"entered_top_ten_within_days": 0})
    assert bad.status_code == 422


# Starting


def test_only_one_scan_runs_at_a_time(broker, add, session_for, first):
    with pytest.raises(ApiError, match="Add a keyword"):
        start_ranking_scan(broker, session_for(first), None)
    add("one")

    run = start_ranking_scan(broker, session_for(first), None)

    assert start_ranking_scan(broker, session_for(first), None).id == run.id
    assert running_ranking_scan(session_for(first)).id == run.id
    assert broker.queues[QUEUE].qsize() == 1


def test_the_weekly_job_starts_one_scan_where_there_is_something_to_search(
    broker, add, database, session, organizations
):
    first, second = organizations
    third, fourth = Organization(name="Paused"), Organization(name="Nothing left")
    session.add_all([third, fourth])
    session.commit()
    add("crm", model=Competitor)
    add("theirs", organization=second, active=False)
    add("one", organization=third)
    add("crm", model=Keyword, organization=fourth)
    session.add_all(
        [
            DiscoverySettings(organization_id=third.id, paused=True),
            DiscoverySettings(organization_id=first.id),
            RemovedSearchQuery(organization_id=fourth.id, key="best crm reddit"),
        ]
    )
    session.commit()
    context, week = JobContext(database, broker), f"{datetime.now(UTC):%G-W%V}"

    start_weekly_ranking_scans.run(context, week)
    [raw] = broker.queues[QUEUE].queue
    assert Message.decode(raw).args[0] == str(first.id)

    # Also once the first scan is over.
    run = session.scalars(select(JobRun)).one()
    run.status, run.finished_at = "succeeded", datetime.now(UTC)
    session.commit()
    start_weekly_ranking_scans.run(context, week)
    assert broker.queues[QUEUE].qsize() == 1


# Threads with a published reply


@pytest.fixture
def replied(session, first):
    """Adds a published reply in a thread that is already saved."""

    def replied(post, organization=first):
        organization_id = organization.id
        thread = session.scalars(
            select(Thread).where(
                Thread.organization_id == organization_id, Thread.external_id == post
            )
        ).one()
        user = User(email=f"{uuid.uuid4().hex}@example.com", hashed_password="unused")
        session.add(user)
        session.flush()
        session.add(
            OrganizationMember(
                organization_id=organization_id, user_id=user.id, roles=["publisher"]
            )
        )
        poster = Poster(
            organization_id=organization_id,
            user_id=user.id,
            name="Mira",
            job_title="Founder",
            reddit_username=f"mira_{post}",
            disclosure="I work at Acme.",
        )
        session.add(poster)
        session.flush()
        session.add(
            PublishedReply(
                organization_id=organization_id,
                thread_id=thread.id,
                platform="reddit",
                thread_external_id=post,
                thread_url=thread.url,
                text="Words.",
                fingerprint="0" * 64,
                outcome="pass",
                disclosure=poster.disclosure,
                mentions_product=False,
                poster_id=poster.id,
                poster_name=poster.name,
                reddit_username=poster.reddit_username,
                published_by_user_id=user.id,
                published_at=NOW,
                comment_id="kx1",
                url=f"{thread.url}_/kx1/",
            )
        )
        session.commit()

    return replied


def test_a_thread_we_replied_in_is_checked_after_its_searches_are_gone(
    google, add, scan, check, replied, client_for, session, session_for, first
):
    add("kept")
    check("a1", "a2", query="gone", at=NOW - WEEK)
    check("a3", "a4", "a2", query="gone too", at=NOW - WEEK)
    replied("a2")
    # One search is enough: the one where it stood best.
    assert ranking_searches(session_for(first)) == ["kept", "gone"]
    google.answers = {"gone": results("new", None, "a2")}

    assert scan().status == "succeeded"

    assert sorted(google.asked) == ["gone", "kept"]
    owner = client_for(first, Role.OWNER)
    assert history(owner, first, "a2") == {"gone": [2, 3], "gone too": [3]}
    # It brings nothing new from a search that people removed.
    assert set(listed(owner, first)) == {"a1", "a2", "a3", "a4"}


def test_no_extra_search_while_one_still_finds_the_thread(add, check, replied, session_for, first):
    add("kept")
    check("a1", query="kept")
    check("a1", query="gone")
    replied("a1")
    assert ranking_searches(session_for(first)) == ["kept"]


def test_a_thread_only_fresh_scans_found_is_measured_once_we_replied(
    check, replied, client_for, session_for, first
):
    own = session_for(first)
    for post in ("a1", "a2"):
        save_results(
            own, results(post), query="best crm", feed=SearchFeed.FRESH, checked_at=NOW - WEEK
        )
    own.commit()
    replied("a1")
    check("a9", at=NOW - timedelta(days=1))
    owner = client_for(first, Role.OWNER)
    threads = listed(owner, first)
    assert threads["a1"]["google_position"] is None
    assert threads["a1"]["google_position_checked_at"] is not None
    assert threads["a2"]["google_position_checked_at"] is None
    # Getting there later is news.
    check("a1")
    thread = listed(owner, first)["a1"]
    assert (thread["google_position"], thread["entered_top_ten_query"]) == (1, "best crm")


def test_the_weekly_scan_starts_for_published_replies_alone(
    database, broker, check, replied, organizations, session
):
    first, second = organizations
    check("a1")
    check("a1", organization=second)
    replied("a1")
    context = JobContext(database, broker)
    start_weekly_ranking_scans.run(context, f"{datetime.now(UTC):%G-W%V}")
    [raw] = broker.queues[QUEUE].queue
    assert Message.decode(raw).args[0] == str(first.id)


# Separate organizations


@pytest.mark.parametrize("role", Role)
def test_positions_are_for_those_who_may_see_threads(check, client_for, first, session, role):
    check("a1")
    thread = session.scalars(select(Thread)).one()
    client = client_for(first, role)
    expected = 403 if role is Role.ANALYST else 200

    assert client.get(path(first, f"/{thread.id}")).status_code == expected
    params = {"entered_top_ten_within_days": 7}
    assert client.get(path(first), params=params).status_code == expected


def test_another_organization_sees_only_its_own_positions(
    check, client_for, organizations, session, session_for
):
    first, second = organizations
    check("a1")
    check("a2", "a1", organization=second)
    session.add(DiscoverySettings(organization_id=second.id, paused=True))
    session.commit()
    owner, stranger = client_for(first, Role.OWNER), client_for(second, Role.OWNER)

    assert history(owner, first, "a1") == {"best crm": [1]}
    assert history(stranger, second, "a1") == {"best crm": [2]}
    theirs = listed(stranger, second)["a1"]
    for organization in organizations:
        assert owner.get(path(organization, f"/{theirs['id']}")).status_code == 404

    own = session_for(first)
    for model, count in ((ThreadPositionCheck, 1), (RankingSearch, 1), (DiscoverySettings, 0)):
        assert own.scalar(select(func.count(model.id))) == count


def test_a_position_cannot_point_into_another_organization(check, session, organizations):
    check("a1")
    finding = session.scalars(select(ThreadFinding)).one()
    session.add(
        ThreadPositionCheck(
            organization_id=organizations[1].id, finding_id=finding.id, checked_at=NOW + WEEK
        )
    )
    with pytest.raises(IntegrityError):
        session.commit()


def test_deleting_the_organization_deletes_its_scans(check, session, first):
    check("a1")
    session.add(DiscoverySettings(organization_id=first.id))
    session.commit()
    session.delete(session.get_one(Organization, first.id))
    session.commit()

    for model in (Thread, ThreadPositionCheck, RankingSearch, DiscoverySettings):
        assert session.scalar(select(func.count()).select_from(model)) == 0


def test_a_search_inside_one_subreddit_never_gives_a_position(
    add, replied, session_for, first, client_for
):
    add("crm", model=Keyword)
    add("saas", model=Subreddit)
    own = session_for(first)
    inside = "site:reddit.com/r/saas (crm)"
    save_results(own, results("a1"), query=inside, feed=SearchFeed.FRESH, checked_at=NOW)
    own.commit()
    replied("a1")

    assert ranking_searches(own) == ["best crm reddit"]
    assert organization_searches(own) == ["best crm reddit"]
    assert listed(client_for(first, Role.OWNER), first)["a1"]["google_position"] is None


def test_a_scan_that_gives_up_tells_who_manages_integrations(
    google, add, scan, session, client_for, first
):
    client_for(first, Role.OWNER)
    add("one", "two")
    down = ProviderError("scripted", "answered with status 401")
    told = select(func.count(Notification.id)).where(Notification.kind == "integration_failed")

    google.answers = {"one": down, "two": results("a2")}
    assert scan().error_code == "searches_failed"
    assert session.scalar(told) == 0  # Google did answer the other one.

    google.answers = {"three": down}
    session.execute(delete(SearchQuery))
    add("three")
    assert scan().error_code == "searches_failed"
    assert scan().error_code == "searches_failed"
    assert session.scalar(told) == 1
