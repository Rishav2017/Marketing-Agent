"""Sends repeating jobs. Start with: python -m reach_copilot.jobs.scheduler

Each period is sent once, even with several schedulers or after a restart. A scheduler
that starts late sends the current period, but not older ones it missed.
"""

import signal
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from threading import Event
from typing import Literal

import structlog
from dramatiq.brokers.redis import RedisBroker
from redis.exceptions import RedisError

from reach_copilot.auth.jobs import delete_expired_sessions
from reach_copilot.discovery.fresh import DAILY_HOUR, start_daily_fresh_scans
from reach_copilot.discovery.ranking import start_weekly_ranking_scans
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.job import SystemJob
from reach_copilot.logs import configure_logging
from reach_copilot.monitoring import configure_monitoring
from reach_copilot.notifications.jobs import delete_old_notifications, send_notification_emails
from reach_copilot.organization_data.export import delete_old_exports
from reach_copilot.profile.suggestions import delete_old_suggestions
from reach_copilot.redis_client import build_redis
from reach_copilot.replies.automatic import draft_best_threads
from reach_copilot.replies.reminders import start_status_reminders
from reach_copilot.scoring.jobs import start_daily_scoring
from reach_copilot.settings import Settings
from reach_copilot.threads.text_intake import delete_old_thread_text
from reach_copilot.visibility.runs import delete_old_answers, start_weekly_visibility_checks

log = structlog.get_logger(__name__)

CHECK_EVERY_SECONDS = 30
REMEMBER_PERIOD_SECONDS = 15 * 24 * 60 * 60

# Marks the period and queues the message in one step, so a crash can neither lose the
# period nor send it twice. The last two commands are what Dramatiq's own enqueue does.
SEND_ONCE = """
if not redis.call('set', KEYS[1], '1', 'NX', 'EX', ARGV[1]) then return 0 end
redis.call('hset', KEYS[2] .. '.msgs', ARGV[2], ARGV[3])
redis.call('rpush', KEYS[2], ARGV[2])
return 1
"""


@dataclass(frozen=True)
class Schedule:
    """Runs a job each day, or each Monday, from the given hour in UTC, or every five minutes.

    The job receives the period it is for, such as "2026-12-28", "2026-W53" or
    "2026-12-28T09:05".
    """

    job: SystemJob[[str]]
    every: Literal["five_minutes", "day", "week"]
    hour: int = 0

    def period(self, now: datetime) -> str:
        if self.every == "five_minutes":
            now = now.astimezone(UTC)
            return now.replace(minute=now.minute // 5 * 5).strftime("%Y-%m-%dT%H:%M")
        shifted = now.astimezone(UTC) - timedelta(hours=self.hour)
        return shifted.strftime("%G-W%V" if self.every == "week" else "%Y-%m-%d")


# Every scheduled job. Each one must also be in the worker's JOBS.
SCHEDULES: list[Schedule] = [
    Schedule(delete_expired_sessions, "day", hour=3),
    Schedule(send_notification_emails, "five_minutes"),
    Schedule(delete_old_notifications, "day", hour=3),
    Schedule(delete_old_suggestions, "day", hour=3),
    Schedule(start_weekly_visibility_checks, "week"),
    Schedule(start_daily_scoring, "day", hour=4),
    Schedule(start_status_reminders, "day", hour=8),
    Schedule(start_weekly_ranking_scans, "week", hour=1),
    Schedule(start_daily_fresh_scans, "day", hour=DAILY_HOUR),
    Schedule(draft_best_threads, "five_minutes"),
    Schedule(delete_old_thread_text, "day", hour=3),
    Schedule(delete_old_answers, "day", hour=3),
    Schedule(delete_old_exports, "five_minutes"),
]


def send_due(broker: RedisBroker, schedules: Iterable[Schedule], now: datetime) -> None:
    """Send each schedule's current period, unless it was already sent."""
    send_once = broker.client.register_script(SEND_ONCE)
    for schedule in schedules:
        name, period = schedule.job.name, schedule.period(now)
        message = schedule.job.message((period,), {}, once_key=period)
        # Dramatiq's Redis queue finds a message by this option.
        message = message.copy(options={"redis_message_id": message.message_id})
        marker = f"reach:schedule:{name}:{period}"
        queue = f"{broker.namespace}:{message.queue_name}"
        sent = send_once(
            keys=[marker, queue],
            args=[REMEMBER_PERIOD_SECONDS, message.message_id, message.encode()],
        )
        if sent:
            log.info("scheduled_job_sent", job=name, period=period)


def run(broker: RedisBroker, schedules: Iterable[Schedule], stop: Event) -> None:
    while not stop.is_set():
        try:
            send_due(broker, schedules, datetime.now(UTC))
        except RedisError:
            log.exception("redis_unavailable")
        stop.wait(CHECK_EVERY_SECONDS)


def main() -> None:
    settings = Settings()
    configure_logging(settings)
    configure_monitoring(settings)
    stop = Event()
    for signal_number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signal_number, lambda *_: stop.set())
    run(build_broker(build_redis(settings)), SCHEDULES, stop)


if __name__ == "__main__":
    main()
