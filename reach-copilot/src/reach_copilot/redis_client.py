"""Redis connection, shared by background jobs, caching and rate limits."""

from redis import Redis
from redis.backoff import ExponentialBackoff
from redis.retry import Retry

from reach_copilot.settings import Settings


def build_redis(settings: Settings, *, timeout: float = 5, retries: int = 3) -> Redis:
    """Create the connection pool. Nothing connects until the first command."""
    return Redis.from_url(
        str(settings.redis_url),
        socket_connect_timeout=timeout,
        socket_timeout=timeout,
        retry=Retry(ExponentialBackoff(cap=0.5, base=0.05), retries=retries),
    )
