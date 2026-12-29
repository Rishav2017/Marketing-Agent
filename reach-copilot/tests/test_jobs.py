import multiprocessing
import time
import uuid
from contextlib import contextmanager
from threading import Event

import pytest
from dramatiq import Worker
from dramatiq.brokers.stub import StubBroker
from dramatiq.middleware import Retries, TimeLimitExceeded
from redis import Redis
from sqlalchemy import select

from reach_copilot.jobs.broker import build_broker, job_middleware
from reach_copilot.jobs.job import QUEUE, declare_jobs, organization_job, system_job
from reach_copilot.jobs.scheduler import SCHEDULES
from reach_copilot.jobs.worker import JOBS
from reach_copilot.models import Poster

WAIT_MS = 10_000


@contextmanager
def running(broker, engine, *jobs, retry_ms=1):
    """Run these jobs on two threads, retrying quickly."""
    for middleware in broker.middleware:
        if isinstance(middleware, Retries):
            middleware.min_backoff = retry_ms
    declare_jobs(broker, engine, jobs)
    worker = Worker(broker, worker_timeout=20, worker_threads=2)
    worker.start()
    try:
        yield
    finally:
        worker.stop()


@pytest.fixture
def stub(redis_client):
    return StubBroker(middleware=job_middleware(redis_client))


@pytest.fixture
def queue(redis_client):
    """The real Redis queue."""
    return build_broker(redis_client)


def once_state(client):
    """The stored value for the only once key in use."""
    (key,) = client.keys("reach:once:*")
    return key, client.get(key)


def test_a_job_sees_and_changes_only_its_organization(stub, session, organizations):
    first, second = organizations
    session.add_all(
        [
            Poster(organization_id=first.id, name="Ann", reddit_username="ann"),
            Poster(organization_id=second.id, name="Bob", reddit_username="bob"),
        ]
    )
    session.commit()
    seen = []

    @organization_job()
    def rename_posters(session, suffix):
        for poster in session.scalars(select(Poster)):
            seen.append(poster.name)
            poster.name += suffix

    with running(stub, session.get_bind(), rename_posters):
        rename_posters.send(stub, first.id, "!")
        stub.join(QUEUE, timeout=WAIT_MS)

    session.expire_all()
    assert seen == ["Ann"]
    assert set(session.scalars(select(Poster.name))) == {"Ann!", "Bob"}


def test_a_failed_job_saves_nothing(stub, session, organizations):
    @organization_job(max_retries=0)
    def add_then_fail(session):
        session.add(Poster(name="Ann", reddit_username="ann"))
        session.flush()
        raise ValueError("boom")

    with running(stub, session.get_bind(), add_then_fail):
        add_then_fail.send(stub, organizations[0].id)
        with pytest.raises(ValueError):
            stub.join(QUEUE, timeout=WAIT_MS)

    assert session.scalars(select(Poster)).all() == []


def test_retries_stop_at_the_limit(stub, engine):
    attempts = []

    @system_job(max_retries=2)
    def always_fails(context):
        attempts.append(1)
        raise ValueError("boom")

    with running(stub, engine, always_fails):
        always_fails.send(stub)
        with pytest.raises(ValueError):
            stub.join(QUEUE, timeout=WAIT_MS)

    assert len(attempts) == 3


def test_a_job_over_its_time_limit_is_stopped(stub, engine):
    @system_job(max_retries=0, time_limit_seconds=1)
    def too_slow(context):
        while True:
            time.sleep(0.01)

    stub.emit_after("process_boot")  # starts the time limit watcher, as the real worker does
    with running(stub, engine, too_slow):
        too_slow.send(stub)
        with pytest.raises(TimeLimitExceeded):
            stub.join(QUEUE, timeout=WAIT_MS)


def test_a_system_job_can_send_organization_jobs(stub, engine):
    organization_id = uuid.uuid4()
    done = []

    @organization_job()
    def child(session, word):
        done.append((session.info["organization_id"], word))

    @system_job()
    def parent(context):
        child.send(context.broker, organization_id, "hi")

    with running(stub, engine, child, parent):
        parent.send(stub)
        stub.join(QUEUE, timeout=WAIT_MS)

    assert done == [(organization_id, "hi")]


def test_a_repeated_key_runs_once_per_organization(queue, engine):
    first, second = uuid.uuid4(), uuid.uuid4()
    runs = []

    @organization_job()
    def scan(session, word):
        runs.append((session.info["organization_id"], word))

    with running(queue, engine, scan):
        scan.send_once(queue, first, "monday", "a")
        queue.join(QUEUE, timeout=WAIT_MS)
        scan.send_once(queue, first, "monday", "a")
        scan.send_once(queue, second, "monday", "a")
        scan.send_once(queue, first, "tuesday", "a")
        queue.join(QUEUE, timeout=WAIT_MS)

    assert len(runs) == 3
    assert set(runs) == {(first, "a"), (second, "a")}


def test_a_failed_keyed_job_retries_until_it_succeeds(queue, engine):
    organization_id = uuid.uuid4()
    attempts = []

    @organization_job(max_retries=3)
    def flaky(session):
        attempts.append(1)
        if len(attempts) < 3:
            raise ValueError("boom")

    with running(queue, engine, flaky):
        flaky.send_once(queue, organization_id, "key")
        queue.join(QUEUE, timeout=WAIT_MS)
        flaky.send_once(queue, organization_id, "key")
        queue.join(QUEUE, timeout=WAIT_MS)

    assert len(attempts) == 3


def test_a_key_can_be_sent_again_after_every_retry_failed(queue, engine, redis_client):
    attempts = []

    @organization_job(max_retries=0)
    def broken(session):
        attempts.append(1)
        raise ValueError("boom")

    with running(queue, engine, broken):
        for _ in range(2):
            broken.send_once(queue, uuid.UUID(int=1), "key")
            queue.join(QUEUE, timeout=WAIT_MS)

    assert len(attempts) == 2
    assert redis_client.keys("reach:once:*") == []


@pytest.mark.parametrize("first_attempt_fails", [False, True])
def test_a_duplicate_waits_for_the_running_attempt(
    queue, engine, redis_client, first_attempt_fails
):
    started, finish = Event(), Event()
    attempts = []

    @organization_job(max_retries=0)
    def slow(session):
        attempts.append(1)
        if len(attempts) == 1:
            started.set()
            finish.wait(5)
            if first_attempt_fails:
                raise ValueError("boom")

    with running(queue, engine, slow):
        slow.send_once(queue, uuid.UUID(int=1), "key")
        assert started.wait(5)
        key, _ = once_state(redis_client)
        redis_client.pexpire(key, 1000)  # so the duplicate waits one second, not six minutes
        slow.send_once(queue, uuid.UUID(int=1), "key")
        time.sleep(0.2)
        assert len(attempts) == 1
        finish.set()
        queue.join(QUEUE, timeout=WAIT_MS)

    assert len(attempts) == (2 if first_attempt_fails else 1)


def test_a_late_failure_does_not_release_someone_elses_claim(queue, engine, redis_client):
    @organization_job(max_retries=0)
    def overrun(session):
        key, _ = once_state(redis_client)
        redis_client.set(key, "another attempt")
        raise ValueError("boom")

    with running(queue, engine, overrun):
        overrun.send_once(queue, uuid.UUID(int=1), "key")
        queue.join(QUEUE, timeout=WAIT_MS)

    assert once_state(redis_client)[1] == b"another attempt"


def test_a_keyed_job_does_not_run_unprotected_when_redis_fails(engine):
    down = Redis(host="127.0.0.1", port=1, retry=None)
    broker = StubBroker(middleware=job_middleware(down), fail_fast_default=False)
    runs = []

    @organization_job(max_retries=1)
    def guarded(session):
        runs.append(1)

    with running(broker, engine, guarded):
        guarded.send_once(broker, uuid.uuid4(), "key")
        broker.join(QUEUE, timeout=WAIT_MS)

    assert runs == []
    assert len(broker.dead_letters) == 1


@organization_job(max_retries=0)
def dies_the_first_time(session):
    """Hangs on the first attempt, so the test can kill the worker."""
    client = Redis.from_url(session.get_bind().redis_url)
    if client.incr("attempts") == 1:
        time.sleep(60)


class FakeEngine:
    """Lets the job above find Redis from another process. It uses no database."""

    def __init__(self, redis_url):
        self.redis_url = redis_url


def work_until_killed(redis_url):
    broker = build_broker(Redis.from_url(redis_url))
    declare_jobs(broker, FakeEngine(redis_url), [dies_the_first_time])
    Worker(broker, worker_threads=1).start()
    time.sleep(60)


def test_a_job_runs_again_after_its_worker_is_killed(queue, redis_client, test_settings):
    redis_url = str(test_settings.redis_url)
    dies_the_first_time.send_once(queue, uuid.UUID(int=1), "key")
    process = multiprocessing.get_context("spawn").Process(
        target=work_until_killed, args=(redis_url,)
    )
    process.start()
    try:
        deadline = time.monotonic() + 20
        while redis_client.get("attempts") != b"1":
            assert time.monotonic() < deadline, "the first worker never started the job"
            time.sleep(0.02)
    finally:
        process.kill()
        process.join()

    key, _ = once_state(redis_client)
    assert 0 < redis_client.pttl(key) <= (5 + 1) * 60 * 1000
    redis_client.pexpire(key, 500)

    # Notice the dead worker at once instead of after a minute.
    queue.heartbeat_timeout = 200
    queue.maintenance_chance = 1_000_000
    with running(queue, FakeEngine(redis_url), dies_the_first_time):
        deadline = time.monotonic() + 10
        while once_state_or_none(redis_client) != b"done":
            assert time.monotonic() < deadline, "the job was not delivered again"
            time.sleep(0.02)

    assert redis_client.get("attempts") == b"2"


def once_state_or_none(client):
    # Look once: a claim can expire between two looks.
    keys = client.keys("reach:once:*")
    return client.get(keys[0]) if keys else None


def test_every_scheduled_job_is_known_to_the_workers():
    assert {schedule.job for schedule in SCHEDULES} <= set(JOBS)


def test_only_a_job_out_of_retries_is_reported(stub, engine, monkeypatch):
    reported = []
    monkeypatch.setattr(
        "reach_copilot.jobs.failures.report_error",
        lambda error, **tags: reported.append((type(error), tags)),
    )
    attempts = []

    @system_job(max_retries=2)
    def recovers(context):
        attempts.append("recovers")
        if len(attempts) == 1:
            raise ValueError("temporary")

    @system_job(max_retries=1)
    def never_works(context):
        raise ZeroDivisionError

    with running(stub, engine, recovers, never_works):
        recovers.send(stub)
        never_works.send(stub)
        stub.join(QUEUE, timeout=WAIT_MS, fail_fast=False)

    assert attempts == ["recovers", "recovers"]
    assert reported == [(ZeroDivisionError, {"job": "never_works"})]
