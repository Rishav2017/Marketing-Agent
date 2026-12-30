"""Makes requests that can only reach public addresses.

Name lookup, the public-address check and the connection happen in one place, using the
same answer, so a host cannot pass the check and then point somewhere else.
httpcore2 is the engine inside httpx2. Used directly, it follows no redirects, keeps no
cookies and ignores proxy settings.
"""

import ssl
import time
import zlib
from collections.abc import Callable, Iterable, Mapping
from contextlib import closing
from dataclasses import dataclass, field
from email.message import Message
from typing import Any

import httpcore2
import httpx2

from reach_copilot.website.addresses import (
    Resolver,
    parse_url,
    public_addresses,
    system_resolver,
)
from reach_copilot.website.results import FetchError, Limits, Reason

USER_AGENT = "ReachCopilot/1.0"
HEADERS: Mapping[bytes | str, bytes | str] = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,text/plain;q=0.5",
    "Accept-Encoding": "gzip",
    "Connection": "close",
}
HTML_TYPES = {"text/html", "application/xhtml+xml"}
REDIRECTS = {301, 302, 303, 307, 308}
GZIP = 16 + zlib.MAX_WBITS


@dataclass(frozen=True)
class Network:
    """How to reach the internet. Tests replace parts; the address checks always apply."""

    resolve: Resolver = system_resolver
    dialer: httpcore2.NetworkBackend = field(default_factory=httpcore2.SyncBackend)
    ssl_context: ssl.SSLContext = field(default_factory=httpcore2.default_ssl_context)


@dataclass(frozen=True)
class Response:
    url: httpx2.URL
    charset: str | None
    body: bytes


class Fetcher:
    def __init__(self, limits: Limits, network: Network) -> None:
        self.limits = limits
        self.network = network
        self.deadline = time.monotonic() + limits.total_timeout

    def out_of_time(self) -> bool:
        return time.monotonic() >= self.deadline

    def get(
        self,
        url: httpx2.URL,
        *,
        before_request: Callable[[httpx2.URL], None],
        html_only: bool = True,
    ) -> Response:
        """Follows redirects. `before_request` may refuse each address by raising FetchError."""
        for _ in range(self.limits.max_redirects + 1):
            url = parse_url(str(url))
            before_request(url)
            answer = self._request(url, html_only)
            if isinstance(answer, Response):
                return answer
            url = answer
        raise FetchError(Reason.TOO_MANY_REDIRECTS)

    def _request(self, url: httpx2.URL, html_only: bool) -> Response | httpx2.URL:
        """The page, or the address it redirects to."""
        if self.out_of_time():
            raise FetchError(Reason.OUT_OF_TIME)
        deadline = min(time.monotonic() + self.limits.request_timeout, self.deadline)
        target = httpcore2.URL(
            scheme=url.raw_scheme, host=url.raw_host, port=url.port, target=url.raw_path
        )
        connection = httpcore2.HTTPConnection(
            target.origin,
            ssl_context=self.network.ssl_context,
            network_backend=PublicOnlyBackend(self.network, deadline),
        )
        try:
            with closing(connection), connection.stream("GET", target, headers=HEADERS) as answer:
                return self._read(url, answer, html_only)
        except FetchError as error:
            if error.reason is Reason.TIMEOUT and self.out_of_time():
                raise FetchError(Reason.OUT_OF_TIME) from error
            raise
        except httpcore2.TimeoutException as error:
            reason = Reason.OUT_OF_TIME if self.out_of_time() else Reason.TIMEOUT
            raise FetchError(reason) from error
        except httpcore2.NetworkError as error:
            raise FetchError(Reason.CONNECTION_FAILED) from error
        except (httpcore2.ProtocolError, zlib.error) as error:
            raise FetchError(Reason.BAD_RESPONSE) from error

    def _read(
        self, url: httpx2.URL, answer: httpcore2.Response, html_only: bool
    ) -> Response | httpx2.URL:
        headers = httpx2.Headers(answer.headers)
        if answer.status in REDIRECTS and "location" in headers:
            try:
                return url.join(headers["location"])
            except (httpx2.InvalidURL, ValueError) as error:
                raise FetchError(Reason.INVALID_ADDRESS) from error
        if answer.status != 200:
            message = f"The website answered with error {answer.status}."
            raise FetchError(Reason.HTTP_ERROR, message, status=answer.status)

        content_type = Message()
        content_type["content-type"] = headers.get("content-type", "application/octet-stream")
        if html_only and content_type.get_content_type() not in HTML_TYPES:
            raise FetchError(Reason.NOT_HTML)
        encoding = headers.get("content-encoding", "identity").strip().lower()
        body = read_body(answer.iter_stream(), encoding, self.limits.max_page_bytes)
        return Response(url, content_type.get_content_charset(), body)


def read_body(chunks: Iterable[bytes], encoding: str, limit: int) -> bytes:
    """Never holds much more than `limit` bytes, however small the compressed data is."""
    if encoding not in ("identity", "", "gzip", "x-gzip"):
        raise FetchError(Reason.BAD_RESPONSE)  # we only offered gzip
    unzip = zlib.decompressobj(GZIP) if "gzip" in encoding else None
    body = bytearray()
    for chunk in chunks:
        body += unzip.decompress(chunk, limit + 1 - len(body)) if unzip else chunk
        if len(body) > limit:
            raise FetchError(Reason.TOO_LARGE)
        if unzip and unzip.eof:
            break
    if unzip and not unzip.eof:
        raise FetchError(Reason.BAD_RESPONSE)
    return bytes(body)


class PublicOnlyBackend(httpcore2.NetworkBackend):
    """Connects to the exact addresses that were checked, never to a host name."""

    def __init__(self, network: Network, deadline: float) -> None:
        self.network = network
        self.deadline = deadline

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore2.SOCKET_OPTION] | None = None,
    ) -> httpcore2.NetworkStream:
        time_left = self.deadline - time.monotonic()
        addresses = public_addresses(host, self.network.resolve, time_left)
        for position, address in enumerate(addresses):
            time_left = self.deadline - time.monotonic()
            if time_left <= 0:
                break
            try:
                stream = self.network.dialer.connect_tcp(
                    address,
                    port,
                    timeout=time_left / (len(addresses) - position),
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore2.ConnectError, httpcore2.ConnectTimeout):
                continue
            return DeadlineStream(stream, self.deadline)
        raise FetchError(Reason.CONNECTION_FAILED)


class DeadlineStream(httpcore2.NetworkStream):
    """Ends the whole exchange on time, even if the server keeps sending a little."""

    def __init__(self, stream: httpcore2.NetworkStream, deadline: float) -> None:
        self.stream = stream
        self.deadline = deadline

    def _time_left(self) -> float:
        time_left = self.deadline - time.monotonic()
        if time_left <= 0:
            raise FetchError(Reason.TIMEOUT)
        return time_left

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self.stream.read(max_bytes, self._time_left())

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self.stream.write(buffer, self._time_left())

    def close(self) -> None:
        self.stream.close()

    def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore2.NetworkStream:
        try:
            stream = self.stream.start_tls(ssl_context, server_hostname, self._time_left())
        except httpcore2.ConnectError as error:
            raise FetchError(Reason.TLS_FAILED) from error
        return DeadlineStream(stream, self.deadline)

    def get_extra_info(self, info: str) -> Any:
        return self.stream.get_extra_info(info)
