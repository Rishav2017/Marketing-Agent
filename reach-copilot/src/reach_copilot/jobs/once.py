"""Stops a job from doing the same work twice."""

import uuid
from typing import Any

from dramatiq import Broker, MessageProxy, Middleware
from dramatiq.middleware import MiddlewareError, SkipMessage
from redis import Redis
from redis.exceptions import RedisError

ONCE_KEY = "once_key"
ONCE_TOKEN = "once_token"
DONE = b"done"
REMEMBER_DONE_SECONDS = 14 * 24 * 60 * 60
LEASE_MARGIN_MS = 60_000

# Give up a claim only if it is still ours.
RELEASE = """
if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]) end
"""


class OnceUnavailable(MiddlewareError):
    """Redis could not say whether the work was already done, so the attempt fails."""


class Once(Middleware):
    """Protects messages sent with a once key. Others pass straight through.

    The guarantee, for one job name and key:

    - After an attempt succeeds and that is recorded, the work does not run again for
      14 days, whether the message was sent twice or delivered twice.
    - Two attempts do not run at the same time. A second one waits for the first one's
      claim to end, without using up a retry, and then checks again.
    - A failed attempt gives up its claim, so retries and later sends can run.
    - If a worker dies mid-job, its claim expires one minute after the job's time limit.
      The message is delivered again and then runs. No key stays stuck.

    This is not "exactly once". Work can run again if a worker dies, or Redis is
    unreachable, between the job finishing and that being recorded, or if Redis loses its
    data. Attempts can overlap if a blocking call outlasts the time limit by a minute,
    because the limit cannot interrupt it. So a job's writes should be safe to repeat.
    """

    def __init__(self, redis: Redis) -> None:
        self.redis = redis
        self.release = redis.register_script(RELEASE)

    def before_process_message(self, broker: Broker, message: MessageProxy) -> None:
        key = redis_key(message)
        if key is None:
            return
        time_limit = broker.get_actor(message.actor_name).options["time_limit"]
        token = str(uuid.uuid4())
        try:
            if self.redis.set(key, token, nx=True, px=time_limit + LEASE_MARGIN_MS):
                message.options[ONCE_TOKEN] = token
                return
            if self.redis.get(key) != DONE:
                remaining = self.redis.pttl(key)
                broker.enqueue(message, delay=max(remaining, 0) + 100)  # type: ignore[arg-type]
        except RedisError as error:
            # Dramatiq ignores other errors raised here and would run the job unprotected.
            raise OnceUnavailable("Redis is unavailable") from error
        raise SkipMessage("Already done, or running now")

    def after_process_message(
        self,
        broker: Broker,
        message: MessageProxy,
        *,
        result: Any = None,
        exception: BaseException | None = None,
    ) -> None:
        key = redis_key(message)
        token = message.options.pop(ONCE_TOKEN, None)
        if key is None or token is None:
            return
        if exception is None:
            self.redis.set(key, DONE, ex=REMEMBER_DONE_SECONDS)
        else:
            self.release(keys=[key], args=[token])


def redis_key(message: MessageProxy) -> str | None:
    key = message.options.get(ONCE_KEY)
    return None if key is None else f"reach:once:{message.actor_name}:{key}"
