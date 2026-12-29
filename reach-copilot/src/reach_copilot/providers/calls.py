"""Calling an outside service: time limits, retries and one kind of failure."""

import math
import random
import time
from collections.abc import Callable

import httpx2

ATTEMPTS = 3
FIRST_WAIT_SECONDS = 1.0
RETRYABLE_STATUSES = {408, 409, 425, 429}
# These happen before a request is sent, so it cannot have cost anything.
NEVER_SENT = (httpx2.ConnectError, httpx2.ConnectTimeout, httpx2.PoolTimeout)


class ProviderError(Exception):
    """An outside service failed. `retryable` says whether trying later could help.

    `cost_unknown` means the service may have done the work, and charged for it, anyway.
    """

    def __init__(
        self, provider: str, reason: str, *, retryable: bool = False, cost_unknown: bool = False
    ) -> None:
        super().__init__(f"{provider}: {reason}")
        self.provider = provider
        self.reason = reason
        self.retryable = retryable
        self.cost_unknown = cost_unknown


def call_provider[T](
    provider: str,
    call: Callable[[float], T],
    *,
    timeout: float,
    attempts: int = ATTEMPTS,
    total_timeout: float = math.inf,
) -> T:
    """Run `call`, trying again after temporary failures, then raise ProviderError.

    `call` is given the seconds allowed for one attempt and must pass them to its HTTP client.
    `total_timeout` limits all attempts and the waits between them together.
    """
    deadline = time.monotonic() + total_timeout
    for attempt in range(1, attempts + 1):
        try:
            return call(min(timeout, deadline - time.monotonic()))
        except (ProviderError, TimeoutError, httpx2.HTTPError) as error:
            failure = as_provider_error(provider, error)
        if not failure.retryable or attempt == attempts:
            break
        # Waits double each time, with some randomness so callers do not retry in step.
        wait = FIRST_WAIT_SECONDS * 2 ** (attempt - 1) * random.uniform(0.5, 1)
        if time.monotonic() + wait >= deadline:
            break
        time.sleep(wait)
    raise failure


def as_provider_error(provider: str, error: Exception) -> ProviderError:
    """Describe a failure without its URL, which can contain an API key."""
    if isinstance(error, ProviderError):
        return error
    if isinstance(error, (TimeoutError, httpx2.TimeoutException)):
        return ProviderError(provider, "timed out", retryable=True)
    if isinstance(error, httpx2.HTTPStatusError):
        status = error.response.status_code
        retryable = status in RETRYABLE_STATUSES or status >= 500
        return ProviderError(provider, f"answered with status {status}", retryable=retryable)
    retryable = isinstance(error, httpx2.TransportError)
    return ProviderError(provider, f"request failed ({type(error).__name__})", retryable=retryable)
