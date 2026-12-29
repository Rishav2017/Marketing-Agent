from datetime import UTC, datetime, timedelta

import pytest
from dramatiq import Worker
from sqlalchemy import select

from reach_copilot.auth import jobs
from reach_copilot.auth.sessions import SESSION_SECONDS
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.job import QUEUE, JobContext, declare_jobs
from reach_copilot.jobs.scheduler import SCHEDULES, send_due
from reach_copilot.jobs.worker import JOBS
from reach_copilot.models import SessionToken, User


@pytest.fixture
def tokens(session):
    """Five expired sessions, and one that ends in a minute."""
    user = User(email="ann@example.com", hashed_password="unused")
    session.add(user)
    session.flush()
    ends = datetime.now(UTC) - timedelta(seconds=SESSION_SECONDS)
    ages = {f"expired-{i}": ends - timedelta(seconds=1) for i in range(5)}
    ages["current"] = ends + timedelta(minutes=1)
    for name, created_at in ages.items():
        session.add(SessionToken(token=name, user_id=user.id, created_at=created_at))
    session.commit()


def remaining(session):
    session.rollback()
    return sorted(session.scalars(select(SessionToken.token)))


@pytest.mark.parametrize("batch_size", [2, 5, 1000])
def test_every_batch_of_expired_sessions_is_deleted(tokens, session, monkeypatch, batch_size):
    monkeypatch.setattr(jobs, "BATCH_SIZE", batch_size)

    jobs.delete_expired_sessions.run(JobContext(session.get_bind(), None), "2026-12-28")

    assert remaining(session) == ["current"]


def test_a_session_locked_by_someone_else_does_not_hold_up_the_job(tokens, session):
    locked = select(SessionToken).where(SessionToken.token == "expired-3")
    session.scalars(locked.with_for_update()).one()

    jobs.delete_expired_sessions.run(JobContext(session.get_bind(), None), "2026-12-28")

    assert remaining(session) == ["current", "expired-3"]


def test_the_daily_schedule_runs_it_in_a_worker(tokens, session, redis_client):
    broker = build_broker(redis_client)
    send_due(broker, SCHEDULES, datetime.now(UTC))
    declare_jobs(broker, session.get_bind(), JOBS)
    worker = Worker(broker, worker_timeout=20, worker_threads=1)
    worker.start()
    try:
        broker.join(QUEUE, timeout=10_000)
    finally:
        worker.stop()

    assert remaining(session) == ["current"]
