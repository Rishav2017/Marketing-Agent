"""Following background jobs: how runs change, the endpoints and the live stream."""

import json
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Event

import httpx2
import pytest
import uvicorn
from dramatiq import Worker
from dramatiq.brokers.stub import StubBroker
from dramatiq.middleware import Retries, TimeLimitExceeded
from redis import Redis
from sqlalchemy import delete, select, update

from reach_copilot.auth.sessions import SESSION_COOKIE
from reach_copilot.jobs import stream
from reach_copilot.jobs.broker import build_broker, job_middleware
from reach_copilot.jobs.job import QUEUE, declare_jobs, tracked_job
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.runs import RunFailed, RunOver, begin
from reach_copilot.models import OrganizationMember, Poster, Role, SessionToken
from reach_copilot.tenancy import all_organizations_session, organization_session

WAIT_MS = 10_000
SECRET = "jane@customer.example said hello"


@pytest.fixture
def stub(redis_client):
    return StubBroker(middleware=job_middleware(redis_client))


@contextmanager
def working(broker, engine, *jobs):
    for middleware in broker.middleware:
        if isinstance(middleware, Retries):
            middleware.min_backoff = 1
    declare_jobs(broker, engine, jobs)
    broker.emit_after("process_boot")  # starts the time limit watcher
    worker = Worker(broker, worker_timeout=20, worker_threads=2)
    worker.start()
    try:
        yield
    finally:
        worker.stop()


def start(job, broker, engine, organization, *args, started_by=None):
    with organization_session(engine, organization.id) as session:
        return job.start(broker, session, started_by, *args).id


def finish_all(broker):
    broker.join(QUEUE, timeout=WAIT_MS, fail_fast=False)


def look(engine, run_id):
    """The run as another connection sees it now."""
    with all_organizations_session(engine) as session:
        return session.get(JobRun, run_id)


def overdue(session, run_id):
    past = datetime.now(UTC) - timedelta(seconds=1)
    session.execute(update(JobRun).where(JobRun.id == run_id).values(deadline_at=past))
    session.commit()


def add_run(session, organization, kind="scan", **values):
    values.setdefault("deadline_at", datetime.now(UTC) + timedelta(hours=1))
    run = JobRun(organization_id=organization.id, kind=kind, **values)
    session.add(run)
    session.commit()
    return run.id


# How a run changes


def test_progress_shows_while_the_job_is_still_working(stub, database, organizations):
    reported, go_on = Event(), Event()
    result = uuid.uuid4()

    @tracked_job()
    def read_pages(session, run, name):
        session.add(Poster(name=name, reddit_username="ann"))
        session.flush()
        run.report("reading_pages", done=3, total=20)
        reported.set()
        go_on.wait(5)
        run.result_id = result

    with working(stub, database, read_pages):
        run_id = start(read_pages, stub, database, organizations[0], "Ann")
        assert reported.wait(5)
        during = look(database, run_id)
        go_on.set()
        finish_all(stub)
    after = look(database, run_id)

    assert (during.status, during.step, during.done, during.total) == (
        "running",
        "reading_pages",
        3,
        20,
    )
    assert during.finished_at is None
    assert (after.status, after.result_id, after.kind) == ("succeeded", result, "read_pages")
    assert after.created_at <= after.started_at <= after.finished_at


def test_a_retry_goes_back_to_running_and_can_succeed(stub, database, organizations):
    seen = []

    @tracked_job(max_retries=2)
    def flaky(session, run):
        seen.append(look(database, run.id).status)
        if len(seen) == 1:
            raise ValueError(SECRET)

    with working(stub, database, flaky):
        run_id = start(flaky, stub, database, organizations[0])
        finish_all(stub)

    run = look(database, run_id)
    assert seen == ["running", "running"]
    assert (run.status, run.attempts, run.error_code) == ("succeeded", 2, None)


def test_only_the_last_failure_marks_it_failed_without_the_reason(stub, database, organizations):
    between = []

    @tracked_job(max_retries=1)
    def broken(session, run):
        between.append(look(database, run.id).status)
        session.add(Poster(name="Ann", reddit_username="ann"))
        session.flush()
        raise ValueError(SECRET)

    with working(stub, database, broken):
        run_id = start(broken, stub, database, organizations[0])
        finish_all(stub)

    run = look(database, run_id)
    assert between == ["running", "running"]
    assert (run.status, run.error_code) == ("failed", "internal_error")
    assert SECRET not in run.error_message
    with organization_session(database, organizations[0].id) as session:
        assert session.scalars(select(Poster)).all() == []


def test_a_run_waiting_for_its_retry_is_queued(stub, database, organizations):
    @tracked_job(max_retries=5)
    def broken(session, run):
        raise ValueError

    with working(stub, database, broken):
        for middleware in stub.middleware:
            if isinstance(middleware, Retries):
                middleware.min_backoff = 60_000
        run_id = start(broken, stub, database, organizations[0])
        deadline = time.monotonic() + 5
        while (run := look(database, run_id)).attempts == 0 or run.status == "running":
            assert time.monotonic() < deadline
            time.sleep(0.02)

    assert run.status == "queued"


def test_a_job_can_stop_with_a_reason_for_the_customer(stub, database, organizations):
    attempts = []

    @tracked_job()
    def blocked(session, run):
        attempts.append(1)
        session.add(Poster(name="Ann", reddit_username="ann"))
        raise RunFailed("website_blocked", "The website does not allow reading.")

    with working(stub, database, blocked):
        run_id = start(blocked, stub, database, organizations[0])
        stub.join(QUEUE, timeout=WAIT_MS)  # not an error for the queue

    run = look(database, run_id)
    assert attempts == [1]
    assert (run.status, run.error_code) == ("failed", "website_blocked")
    assert run.error_message == "The website does not allow reading."
    with organization_session(database, organizations[0].id) as session:
        assert session.scalars(select(Poster)).all() == []


def test_a_run_over_its_time_limit_says_so(stub, database, organizations):
    @tracked_job(max_retries=0, time_limit_seconds=1)
    def too_slow(session, run):
        while True:
            time.sleep(0.01)

    with working(stub, database, too_slow):
        run_id = start(too_slow, stub, database, organizations[0])
        with pytest.raises(TimeLimitExceeded):
            stub.join(QUEUE, timeout=WAIT_MS)

    assert look(database, run_id).error_code == "took_too_long"


@pytest.mark.parametrize("step", ["Reading Jane's page", "", "a" * 51, "two\nlines"])
def test_a_step_must_be_a_code(stub, database, organizations, step):
    @tracked_job(max_retries=0)
    def talkative(session, run):
        run.report(step)

    with working(stub, database, talkative):
        run_id = start(talkative, stub, database, organizations[0])
        finish_all(stub)

    run = look(database, run_id)
    assert (run.status, run.step) == ("failed", None)


def test_a_finished_run_is_not_worked_on_again(stub, database, organizations):
    attempts = []

    @tracked_job()
    def scan(session, run):
        attempts.append(1)

    with working(stub, database, scan):
        run_id = start(scan, stub, database, organizations[0])
        finish_all(stub)
        # Delivered twice, as after a crash between saving and acknowledging.
        stub.enqueue(scan.message((str(organizations[0].id), str(run_id)), {}))
        finish_all(stub)

    assert attempts == [1]


def test_an_attempt_that_was_replaced_saves_nothing(stub, database, organizations):
    organization = organizations[0]

    @tracked_job()
    def overtaken(session, run):
        session.add(Poster(name="Ann", reddit_username="ann"))
        # Another worker takes over, as when this one seemed dead.
        assert begin(database, organization.id, run.id, 60)

    with working(stub, database, overtaken):
        run_id = start(overtaken, stub, database, organization)
        finish_all(stub)

    run = look(database, run_id)
    assert (run.status, run.attempts) == ("running", 2)
    with organization_session(database, organization.id) as session:
        assert session.scalars(select(Poster)).all() == []


def test_a_replaced_attempt_cannot_report_or_fail_the_run(database, session, organizations):
    run_id = add_run(session, organizations[0])
    old = begin(database, organizations[0].id, run_id, 60)
    new = begin(database, organizations[0].id, run_id, 60)

    with pytest.raises(RunOver):
        old.report("old_step")
    old.fail(RunFailed("old", "Old"))
    old.wait_for_retry()
    new.report("new_step")

    run = look(database, run_id)
    assert (run.status, run.step) == ("running", "new_step")


# Sending


def test_nothing_is_sent_when_the_run_cannot_be_saved(stub, database, organizations):
    @tracked_job()
    def scan(session, run):
        raise AssertionError

    declare_jobs(stub, database, [scan])
    with organization_session(database, organizations[0].id) as session:
        session.add(Poster(name=None, reddit_username="ann"))
        with pytest.raises(Exception, match="not-null"):
            scan.start(stub, session, None)

    assert stub.queues[QUEUE].qsize() == 0
    with organization_session(database, organizations[0].id) as session:
        assert session.scalars(select(JobRun)).all() == []


def test_a_run_fails_at_once_when_the_queue_is_unreachable(database, organizations):
    broker = build_broker(Redis(host="127.0.0.1", port=1, retry=None))

    @tracked_job()
    def scan(session, run):
        raise AssertionError

    run_id = start(scan, broker, database, organizations[0])

    run = look(database, run_id)
    assert (run.status, run.error_code) == ("failed", "interrupted")


@pytest.mark.parametrize("status", ["queued", "running"])
def test_a_lost_run_is_shown_as_failed_and_never_runs(
    stub, database, session, organizations, client_for, status
):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    run_id = add_run(session, organization, status=status)
    path = f"/api/v1/organizations/{organization.id}/job-runs"
    assert client.get(f"{path}/{run_id}").json()["status"] == status

    overdue(session, run_id)

    assert begin(database, organization.id, run_id, 60) is None
    assert client.get(path).json()["items"][0]["status"] == "failed"
    body = client.get(f"{path}/{run_id}").json()
    assert (body["status"], body["error"]["code"]) == ("failed", "interrupted")
    assert body["finished_at"] is not None


def test_looking_at_runs_leaves_other_organizations_runs_alone(
    database, session, organizations, client_for
):
    first, second = organizations
    theirs = add_run(session, second)
    overdue(session, theirs)

    client_for(first, Role.OWNER).get(f"/api/v1/organizations/{first.id}/job-runs")

    assert look(database, theirs).status == "queued"


# Endpoints


def test_runs_are_listed_newest_first_by_page_and_kind(session, organizations, client_for):
    first, second = organizations
    client = client_for(first, Role.PUBLISHER)
    scans = [str(add_run(session, first)) for _ in range(3)]
    other = str(add_run(session, first, kind="read_website"))
    add_run(session, second)
    path = f"/api/v1/organizations/{first.id}/job-runs"

    everything = client.get(path).json()
    page = client.get(path, params={"kind": "scan", "limit": 2, "offset": 1}).json()

    assert [item["id"] for item in everything["items"]] == [other, *reversed(scans)]
    assert everything["total"] == 4
    assert [item["id"] for item in page["items"]] == [scans[1], scans[0]]
    assert page["total"] == 3
    assert client.get(path, params={"limit": 101}).status_code == 422


def test_a_run_shows_only_what_people_need(session, organizations, client_for):
    first, _ = organizations
    client = client_for(first, Role.RESEARCHER)
    run_id = add_run(session, first, started_by=client.user_id, status="running", step="reading")

    body = client.get(f"/api/v1/organizations/{first.id}/job-runs/{run_id}").json()

    created = body.pop("created_at")
    assert datetime.fromisoformat(created).tzinfo
    assert body == {
        "id": str(run_id),
        "kind": "scan",
        "status": "running",
        "step": "reading",
        "done": None,
        "total": None,
        "error": None,
        "started_by": str(client.user_id),
        "result_id": None,
        "started_at": None,
        "finished_at": None,
    }


@pytest.mark.parametrize("ending", ["", "/{run}", "/{run}/events"])
def test_only_the_owning_organization_can_reach_a_run(session, organizations, client_for, ending):
    first, second = organizations
    run_id = add_run(session, first)
    outsider = client_for(second, Role.OWNER)
    ending = ending.format(run=run_id)

    assert outsider.get(f"/api/v1/organizations/{first.id}/job-runs{ending}").status_code == 404
    own = outsider.get(f"/api/v1/organizations/{second.id}/job-runs{ending}")
    if ending:
        assert (own.status_code, own.json()["error"]["code"]) == (404, "job_run_not_found")
    else:
        assert own.json() == {"items": [], "total": 0}


@pytest.mark.parametrize("ending", ["", "/{run}", "/{run}/events"])
def test_following_needs_the_view_work_permission(session, organizations, client_for, ending):
    run_id = add_run(session, organizations[0], status="succeeded", finished_at=datetime.now(UTC))
    path = f"/api/v1/organizations/{organizations[0].id}/job-runs{ending.format(run=run_id)}"

    assert client_for(organizations[0], Role.ANALYST).get(path).status_code == 403
    assert client_for(organizations[0], Role.REVIEWER).get(path).status_code == 200


# The live stream, on a real server, because the test client waits for the whole answer.


@pytest.fixture
def server(app, monkeypatch):
    """The app on a free port, with short waits."""
    monkeypatch.setattr(stream, "LOOK_EVERY_SECONDS", 0.02)
    monkeypatch.setattr(stream, "CHECK_ACCESS_EVERY_SECONDS", 0.2)
    config = uvicorn.Config(app, port=0, log_config=None, timeout_graceful_shutdown=2)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run)
    thread.start()
    while not server.started:
        assert thread.is_alive()
        time.sleep(0.01)
    yield f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"
    server.should_exit = True
    thread.join()


@pytest.fixture
def follow(server, session, organizations, client_for):
    """Opens streams of one unfinished run, for one signed-in person."""
    client = client_for(organizations[0], Role.REVIEWER)
    run_id = add_run(session, organizations[0])
    path = f"/api/v1/organizations/{organizations[0].id}/job-runs/{run_id}/events"

    def open_stream():
        return httpx2.stream(
            "GET",
            server + path,
            cookies={SESSION_COOKIE: client.cookies[SESSION_COOKIE]},
            timeout=5,
        )

    open_stream.run_id = run_id
    open_stream.user_id = client.user_id
    return open_stream


def events(response):
    name = None
    for line in response.iter_lines():
        if line.startswith("event: "):
            name = line.removeprefix("event: ")
        elif line.startswith("data: "):
            yield name, json.loads(line.removeprefix("data: "))


def wait_until(condition):
    deadline = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(0.02)


def test_a_stream_sends_each_change_and_ends_when_the_run_does(
    follow, database, organizations, redis_client
):
    with follow() as response:
        received = events(response)
        first = next(received)
        run = begin(database, organizations[0].id, follow.run_id, 60)
        assert next(received)[1]["status"] == "running"
        run.report("reading_pages", 1, 2)
        assert next(received)[1]["step"] == "reading_pages"
        run.fail(RunFailed("website_blocked", "The website does not allow reading."))
        rest = list(received)

    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-store, no-transform"
    assert (first[0], first[1]["status"]) == ("run", "queued")
    assert [data["error"]["code"] for _, data in rest] == ["website_blocked"]
    wait_until(lambda: redis_client.zcard(f"reach:streams:{follow.user_id}") == 0)


def test_reconnecting_gives_the_current_state(follow, database, organizations):
    with follow() as response:
        next(events(response))
    begin(database, organizations[0].id, follow.run_id, 60).fail(RunFailed("gone", "Gone."))

    with follow() as response:
        assert [data["status"] for _, data in events(response)] == ["failed"]


def test_an_idle_stream_pings_and_holds_no_connection(follow, app, monkeypatch):
    monkeypatch.setattr(stream, "PING_AFTER_SECONDS", 0.1)
    monkeypatch.setattr(stream, "LOOK_EVERY_SECONDS", 0.3)

    with follow() as response:
        received = events(response)
        next(received)
        assert next(received) == ("ping", {})
        time.sleep(0.1)  # between two looks
        assert app.state.engine.pool.checkedout() == 0
        assert app.state.async_engine.pool.checkedout() == 0


def test_a_stream_has_a_longest_time(follow, monkeypatch):
    monkeypatch.setattr(stream, "LONGEST_STREAM_SECONDS", 0.3)

    with follow() as response:
        assert len(list(events(response))) == 1


@pytest.mark.parametrize("lost", ["session", "membership", "permission"])
def test_a_stream_ends_when_access_is_lost(follow, session, lost):
    with follow() as response:
        received = events(response)
        next(received)
        if lost == "session":
            session.execute(delete(SessionToken).where(SessionToken.user_id == follow.user_id))
        else:
            member = session.scalars(
                select(OrganizationMember).where(OrganizationMember.user_id == follow.user_id)
            ).one()
            if lost == "membership":
                session.delete(member)
            else:
                member.roles = [Role.ANALYST]
        session.commit()
        assert list(received) == []

    with follow() as response:
        expected = {"session": 401, "membership": 404, "permission": 403}
        assert response.status_code == expected[lost]


def test_a_person_can_open_only_a_few_streams(follow, monkeypatch):
    monkeypatch.setattr(stream, "STREAMS_PER_USER", 1)

    with follow() as response:
        received = events(response)  # letting go of this would close the stream
        next(received)
        time.sleep(0.5)  # long enough to renew its slot
        with follow() as refused:
            assert refused.status_code == 429
            assert json.loads(refused.read())["error"]["code"] == "too_many_streams"
        received.close()

    # Leaving frees the place.
    def can_open():
        with follow() as again:
            return again.status_code == 200

    wait_until(can_open)


def test_a_slot_left_by_a_crashed_server_expires(redis_client, monkeypatch):
    monkeypatch.setattr(stream, "STREAMS_PER_USER", 1)
    monkeypatch.setattr(stream, "SLOT_SECONDS", 1)
    user_id = uuid.uuid4()
    stream.StreamSlot(redis_client, user_id).take()

    with pytest.raises(stream.ApiError):
        stream.StreamSlot(redis_client, user_id).take()
    time.sleep(2)
    stream.StreamSlot(redis_client, user_id).take()
