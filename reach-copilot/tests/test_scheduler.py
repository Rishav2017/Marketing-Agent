from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, timezone
from threading import Event

import pytest
from dramatiq import Message, Worker
from redis import Redis

from reach_copilot.jobs import scheduler
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.job import QUEUE, declare_jobs, system_job
from reach_copilot.jobs.scheduler import Schedule, send_due

MONDAY = datetime(2026, 12, 28, 12, tzinfo=UTC)
runs = []


@system_job()
def tidy(context, period):
    runs.append(period)


def queued_periods(client):
    messages = client.hvals(f"dramatiq:{QUEUE}.msgs")
    return sorted(Message.decode(message).args[0] for message in messages)


@pytest.mark.parametrize(
    ("every", "hour", "now", "period"),
    [
        ("five_minutes", 0, MONDAY + timedelta(minutes=9), "2026-12-28T12:05"),
        ("day", 0, MONDAY, "2026-12-28"),
        ("day", 13, MONDAY, "2026-12-27"),
        ("day", 12, MONDAY, "2026-12-28"),
        ("week", 12, MONDAY, "2026-W53"),
        ("week", 13, MONDAY, "2026-W52"),
        ("week", 0, datetime(2027, 1, 1, tzinfo=UTC), "2026-W53"),
        ("day", 0, datetime(2026, 12, 28, 2, tzinfo=timezone(timedelta(hours=5))), "2026-12-27"),
    ],
)
def test_period_changes_at_the_chosen_hour(every, hour, now, period):
    assert Schedule(tidy, every, hour).period(now) == period


def test_each_period_is_sent_once_even_after_a_restart(redis_client):
    schedules = [Schedule(tidy, "day"), Schedule(tidy, "week")]

    for now in (MONDAY, MONDAY + timedelta(hours=1), MONDAY + timedelta(days=1)):
        send_due(build_broker(redis_client), schedules, now)

    assert queued_periods(redis_client) == ["2026-12-28", "2026-12-29", "2026-W53"]


def test_schedulers_running_together_send_a_period_once(redis_client):
    brokers = [build_broker(redis_client) for _ in range(8)]

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda broker: send_due(broker, [Schedule(tidy, "day")], MONDAY), brokers))

    assert queued_periods(redis_client) == ["2026-12-28"]


def test_a_worker_runs_what_the_scheduler_sent(redis_client, engine):
    """Also proves our queue script still matches how Dramatiq stores messages."""
    runs.clear()
    broker = build_broker(redis_client)
    send_due(broker, [Schedule(tidy, "day")], MONDAY)
    declare_jobs(broker, engine, [tidy])
    worker = Worker(broker, worker_timeout=20, worker_threads=1)
    worker.start()
    try:
        broker.join(QUEUE, timeout=10_000)
    finally:
        worker.stop()

    assert runs == ["2026-12-28"]
    assert redis_client.get("reach:once:tidy:2026-12-28") == b"done"


def test_the_scheduler_keeps_going_while_redis_is_down(monkeypatch):
    broker = build_broker(Redis(host="127.0.0.1", port=1, retry=None))
    stop = Event()
    checks = []

    def count_checks(seconds):
        checks.append(seconds)
        if len(checks) == 2:
            stop.set()

    monkeypatch.setattr(stop, "wait", count_checks)
    scheduler.run(broker, [Schedule(tidy, "day")], stop)

    assert len(checks) == 2
