"""Sends one run's changes to a browser as server-sent events.

An idle stream holds no database session, connection or thread. It looks at the run once a
second with a short query, which is simpler than Redis messages and cannot miss a change.
"""

import time
import uuid
from asyncio import sleep
from collections.abc import AsyncIterator, Awaitable, Callable

import anyio
import structlog
from fastapi.concurrency import run_in_threadpool
from redis import Redis
from redis.exceptions import RedisError
from sqlalchemy.exc import OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError

from reach_copilot.errors import ApiError

log = structlog.get_logger(__name__)

LOOK_EVERY_SECONDS = 1.0
# Also the longest that a stream outlives a sign-out or lost membership.
CHECK_ACCESS_EVERY_SECONDS = 10.0
PING_AFTER_SECONDS = 15.0  # The Next.js forward cuts connections that are silent for 30.
LONGEST_STREAM_SECONDS = 300.0
RECONNECT_MS = 2000

# Browsers open at most six HTTP/1.1 connections to a site. This leaves one for other requests.
STREAMS_PER_USER = 5
# Longer than CHECK_ACCESS_EVERY_SECONDS, which renews it. A crashed server's slots end by it.
SLOT_SECONDS = 30

# Takes a slot in one step, so simultaneous requests cannot pass the limit together.
TAKE_SLOT = """
local now = tonumber(redis.call('time')[1])
redis.call('zremrangebyscore', KEYS[1], '-inf', now)
if not redis.call('zscore', KEYS[1], ARGV[1])
    and redis.call('zcard', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('zadd', KEYS[1], now + ARGV[3], ARGV[1])
redis.call('expire', KEYS[1], ARGV[3])
return 1
"""


class StreamSlot:
    """One of a person's few open streams, counted across all web servers."""

    def __init__(self, redis: Redis, user_id: uuid.UUID) -> None:
        self.redis = redis
        self.key = f"reach:streams:{user_id}"
        self.id = uuid.uuid4().hex

    def take(self) -> None:
        """Take the slot, or keep it for longer."""
        try:
            script = self.redis.register_script(TAKE_SLOT)
            taken = script(keys=[self.key], args=[self.id, STREAMS_PER_USER, SLOT_SECONDS])
        except RedisError as error:
            raise ApiError(
                503, "live_updates_unavailable", "Live updates are unavailable"
            ) from error
        if not taken:
            raise ApiError(429, "too_many_streams", "Too many live updates are open")

    def release(self) -> None:
        try:
            self.redis.zrem(self.key, self.id)
        except RedisError:
            log.warning("stream_slot_not_released")  # It expires by itself.


def event(name: str, data: str) -> str:
    return f"event: {name}\ndata: {data}\n\n"


async def stream_events(
    read: Callable[[], tuple[str, bool]],
    check_access: Callable[[], Awaitable[None]],
    slot: StreamSlot,
) -> AsyncIterator[str]:
    """`read` gives the run as JSON and whether it is finished.

    The slot must already be taken. Ending, for any reason, releases it.
    """
    started = checked = sent = time.monotonic()
    shown: str | None = None
    try:
        yield f"retry: {RECONNECT_MS}\n\n"
        while time.monotonic() - started < LONGEST_STREAM_SECONDS:
            if time.monotonic() - checked >= CHECK_ACCESS_EVERY_SECONDS:
                await check_access()
                await run_in_threadpool(slot.take)
                checked = time.monotonic()
            body, finished = await run_in_threadpool(read)
            if body != shown:
                yield event("run", body)
                shown, sent = body, time.monotonic()
            elif time.monotonic() - sent >= PING_AFTER_SECONDS:
                yield event("ping", "{}")
                sent = time.monotonic()
            if finished:
                return
            await sleep(LOOK_EVERY_SECONDS)
    except ApiError as error:
        # Too late for an error response. The browser gets it when it reconnects.
        log.info("stream_ended", reason=error.code)
    except (OperationalError, PoolTimeoutError):
        log.warning("stream_ended", reason="database_unavailable")
    finally:
        # Leaving cancels this task, and the release must still happen.
        with anyio.CancelScope(shield=True):
            await run_in_threadpool(slot.release)
