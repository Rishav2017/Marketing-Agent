"""The job queue in Redis."""

from dramatiq import Middleware
from dramatiq.brokers.redis import RedisBroker
from dramatiq.middleware import Retries, TimeLimit
from redis import Redis

from reach_copilot.jobs.failures import ReportFailures
from reach_copilot.jobs.once import Once

FIRST_RETRY_MS = 15_000
LONGEST_RETRY_MS = 10 * 60_000


def job_middleware(redis: Redis) -> list[Middleware]:
    """Order matters, because the last one here is the first to see a finished attempt.

    Once gives up its claim, then Retries queues another attempt or gives up, and then
    ReportFailures sees which of those happened.
    """
    return [
        ReportFailures(),
        TimeLimit(),
        Retries(min_backoff=FIRST_RETRY_MS, max_backoff=LONGEST_RETRY_MS),
        Once(redis),
    ]


def build_broker(redis: Redis) -> RedisBroker:
    return RedisBroker(  # type: ignore[no-untyped-call]
        client=redis,
        middleware=job_middleware(redis),
        # Chances in a million, for each queue command. The default can take many minutes to
        # notice a dead worker and hand its jobs to another one.
        maintenance_chance=50_000,
    )
