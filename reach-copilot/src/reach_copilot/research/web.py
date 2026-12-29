"""One request to a research tool or its sign-in service.

People type these addresses, so the rules for customers' websites apply: only https, only
public addresses, checked at the moment of connecting, and no redirects.
"""

import json
import time
from collections.abc import Mapping
from contextlib import closing
from dataclasses import dataclass
from typing import Any

import httpcore2
import httpx2

from reach_copilot.providers.calls import ProviderError
from reach_copilot.website.addresses import parse_url
from reach_copilot.website.fetch import USER_AGENT, Network, PublicOnlyBackend
from reach_copilot.website.results import FetchError, Reason

NAME = "research"
MAX_ANSWER_BYTES = 4_000_000
NETWORK = Network()
# These can pass by themselves. The others mean the address is wrong.
TEMPORARY = {Reason.DNS_FAILED, Reason.CONNECTION_FAILED, Reason.TIMEOUT, Reason.BAD_RESPONSE}


@dataclass(frozen=True)
class Answer:
    status: int
    headers: httpx2.Headers
    body: bytes

    def json(self) -> dict[str, Any]:
        """The object in the body. Empty if there is none."""
        try:
            value = json.loads(self.body)
        except (ValueError, RecursionError):
            return {}
        return value if isinstance(value, dict) else {}


def check_address(address: str) -> httpx2.URL:
    url = parse_url(address)
    if url.scheme != "https":
        raise FetchError(Reason.INVALID_ADDRESS, "The address must start with https://.")
    return url


def exchange(
    method: str,
    address: str,
    *,
    headers: Mapping[str, str] | None = None,
    body: bytes = b"",
    timeout: float = 15,
) -> Answer:
    """Raises ProviderError, whose reason is safe to show, when there is no answer at all."""
    try:
        url = check_address(address)
        target = httpcore2.URL(
            scheme=url.raw_scheme, host=url.raw_host, port=url.port, target=url.raw_path
        )
        sent = {
            "User-Agent": USER_AGENT,
            "Accept-Encoding": "identity",
            "Connection": "close",
            **(headers or {}),
        }
        if body:
            sent["Content-Length"] = str(len(body))
        connection = httpcore2.HTTPConnection(
            target.origin,
            ssl_context=NETWORK.ssl_context,
            network_backend=PublicOnlyBackend(NETWORK, time.monotonic() + timeout),
        )
        with (
            closing(connection),
            connection.stream(
                method,
                target,
                headers=[(name.encode(), value.encode()) for name, value in sent.items()],
                content=body or None,
            ) as answer,
        ):
            content = bytearray()
            for chunk in answer.iter_stream():
                content += chunk
                if len(content) > MAX_ANSWER_BYTES:
                    raise ProviderError(NAME, "Its answer is too large.")
            return Answer(answer.status, httpx2.Headers(answer.headers), bytes(content))
    except FetchError as error:
        retryable = error.reason in TEMPORARY
        raise ProviderError(NAME, error.message, retryable=retryable) from None
    except httpcore2.TimeoutException:
        raise ProviderError(NAME, "It took too long to answer.", retryable=True) from None
    except (httpcore2.NetworkError, httpcore2.ProtocolError):
        raise ProviderError(NAME, "The connection was lost.", retryable=True) from None
