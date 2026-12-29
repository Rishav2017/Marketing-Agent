"""Limits on how often something may be done, counted in Redis.

    @router.post("/ideas", dependencies=[limit("ideas", 10, per=minutes(1), by=signed_in_user)])

`by` is any dependency that returns text naming who is counted. The default is the client's
network address. For a person or an organization, build on `SignedInUser` or `get_access`, so
that outsiders are refused before they use up someone else's limit.

Code that needs several limits at once calls `request.app.state.rate_limiter.take(...)`.
"""

import hashlib
import hmac
import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Literal

import structlog
from fastapi import Depends, Request
from redis import Redis
from redis.exceptions import RedisError

from reach_copilot.client_address import client_address
from reach_copilot.errors import ApiError

log = structlog.get_logger(__name__)

# What to do when Redis cannot count: let the request through, or refuse it.
WhenDown = Literal["allow", "refuse"]

# One step, so requests at the same moment cannot pass together. A refused request uses up
# none of its limits. A count starts with its first request and ends `per` later.
TAKE = """
local refused, wait = 0, 0
for i, key in ipairs(KEYS) do
  if tonumber(redis.call('get', key) or '0') >= tonumber(ARGV[2 * i - 1]) then
    local left = redis.call('pttl', key)
    if left >= wait then refused, wait = i, left end
  end
end
if refused > 0 then return {refused, wait} end
for i, key in ipairs(KEYS) do
  if redis.call('incr', key) == 1 then redis.call('pexpire', key, ARGV[2 * i]) end
end
return {0, 0}
"""


def minutes(count: int) -> timedelta:
    return timedelta(minutes=count)


@dataclass(frozen=True)
class Limit:
    name: str  # Unique in the app.
    count: int
    per: timedelta


class RateLimiter:
    def __init__(self, redis: Redis, secret: str) -> None:
        self.script = redis.register_script(TAKE)
        self.secret = secret.encode()

    def take(self, *uses: tuple[Limit, str], when_down: WhenDown = "allow") -> None:
        """Count one use of each limit by the person named beside it, or answer 429."""
        keys = [self.key(limit, who) for limit, who in uses]
        args = [
            value
            for limit, _ in uses
            for value in (limit.count, limit.per // timedelta(milliseconds=1))
        ]
        try:
            refused, wait_ms = self.script(keys=keys, args=args)
        except RedisError as error:
            log.error("rate_limits_unavailable", error=type(error).__name__, decision=when_down)
            if when_down == "allow":
                return
            raise ApiError(
                503, "try_again_later", "This is not available right now. Please try again soon."
            ) from error
        if refused:
            log.warning("rate_limited", limit=uses[refused - 1][0].name)
            raise too_many_requests(max(1, math.ceil(wait_ms / 1000)))

    def key(self, limit: Limit, who: str) -> str:
        # Hashed with our secret, so Redis holds no email or network addresses.
        name = hmac.new(self.secret, f"rate-limit:{limit.name}:{who}".encode(), hashlib.sha256)
        return f"reach:limit:{limit.name}:{name.hexdigest()}"


def too_many_requests(seconds: int) -> ApiError:
    if seconds < 60:
        wait = "a minute"
    elif (whole_minutes := math.ceil(seconds / 60)) < 60:
        wait = f"{whole_minutes} minutes" if whole_minutes > 1 else "a minute"
    else:
        wait = "an hour" if seconds <= 3600 else f"{math.ceil(seconds / 3600)} hours"
    return ApiError(
        429,
        "too_many_requests",
        f"Too many attempts. Please try again in {wait}.",
        headers={"Retry-After": str(seconds)},
    )


def limit(
    name: str,
    count: int,
    *,
    per: timedelta,
    by: Callable[..., Any] = client_address,
    when_down: WhenDown = "allow",
) -> Any:
    """A dependency that allows `count` requests in each period, for each `by`."""
    rule = Limit(name, count, per)

    # Not async, so FastAPI runs it in a thread and waiting for Redis blocks nobody else.
    def check(request: Request, who: str = Depends(by)) -> None:
        request.app.state.rate_limiter.take((rule, who), when_down=when_down)

    return Depends(check)
