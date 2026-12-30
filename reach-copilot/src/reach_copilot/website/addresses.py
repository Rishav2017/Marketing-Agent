"""Decides which addresses our servers may contact."""

import re
import socket
from collections.abc import Callable
from concurrent.futures import Future
from ipaddress import IPv4Address, IPv4Network, IPv6Address, IPv6Network, ip_address
from threading import Thread

import httpx2

from reach_copilot.website.results import FetchError, Reason

type Resolver = Callable[[str], list[str]]

DEFAULT_PORTS = {"http": 80, "https": 443}
MAX_URL_LENGTH = 2048
REDDIT_DOMAINS = ("reddit.com", "redd.it")

HOST_NAME = re.compile(r"(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{1,63}")
# Browsers and system libraries read a host ending this way as an IPv4 number.
NUMERIC_ENDING = re.compile(r"(?:^|\.)(?:[0-9]+|0x[0-9a-f]*)$")

# Blocks that Python's is_global accepts, or accepts in part.
BLOCKED_IPV4 = [
    IPv4Network("168.63.129.16/32"),  # Azure's internal metadata service
    IPv4Network("192.0.0.0/24"),
    IPv4Network("192.88.99.0/24"),  # 6to4 relays
    IPv4Network("224.0.0.0/3"),  # multicast and reserved
]
# Real IPv6 websites live here. This leaves out loopback, private, link-local, multicast,
# IPv4-mapped and NAT64 addresses.
PUBLIC_IPV6 = IPv6Network("2000::/3")
BLOCKED_IPV6 = [
    IPv6Network("2001::/23"),  # Teredo and other special uses
    IPv6Network("2002::/16"),  # 6to4, which can hide a private IPv4 address
    IPv6Network("3fff::/20"),  # documentation
]


def is_public(address: IPv4Address | IPv6Address) -> bool:
    if not address.is_global:
        return False
    if isinstance(address, IPv4Address):
        return not any(address in network for network in BLOCKED_IPV4)
    return address in PUBLIC_IPV6 and not any(address in network for network in BLOCKED_IPV6)


def parse_url(text: str) -> httpx2.URL:
    """A URL we may request, as far as can be told before looking up its host."""
    try:
        url = httpx2.URL(text)
        host = url.raw_host.decode("ascii").removesuffix(".")
    except (httpx2.InvalidURL, ValueError) as error:
        raise FetchError(Reason.INVALID_ADDRESS) from error
    if (
        len(text) > MAX_URL_LENGTH
        or url.scheme not in DEFAULT_PORTS
        or url.port not in (None, DEFAULT_PORTS[url.scheme])
        or url.userinfo
        or "%" in host
    ):
        raise FetchError(Reason.INVALID_ADDRESS)

    if ":" in host or NUMERIC_ENDING.search(host):
        # Only the standard written form. Others, such as 0x7f.1, can mean different things
        # to different programs.
        try:
            address = ip_address(host)
        except ValueError as error:
            raise FetchError(Reason.INVALID_ADDRESS) from error
        if not is_public(address):
            raise FetchError(Reason.PRIVATE_ADDRESS)
    elif len(host) > 253 or not HOST_NAME.fullmatch(host):
        raise FetchError(Reason.INVALID_ADDRESS)
    if any(host == domain or host.endswith("." + domain) for domain in REDDIT_DOMAINS):
        raise FetchError(Reason.REDDIT)
    return url.copy_with(host=host, raw_path=url.raw_path, fragment=None)


def system_resolver(host: str) -> list[str]:
    return [str(entry[4][0]) for entry in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)]


def public_addresses(host: str, resolve: Resolver, timeout: float) -> list[str]:
    """Every address of the host. Refuses the host if even one of them is not public."""
    try:
        answers = [str(ip_address(host))]
    except ValueError:
        answers = _resolve_within(timeout, resolve, host)
    try:
        addresses = [ip_address(answer) for answer in answers]
    except ValueError as error:
        raise FetchError(Reason.DNS_FAILED) from error
    if not addresses:
        raise FetchError(Reason.DNS_FAILED)
    if not all(is_public(address) for address in addresses):
        raise FetchError(Reason.PRIVATE_ADDRESS)
    return list(dict.fromkeys(str(address) for address in addresses))


def _resolve_within(timeout: float, resolve: Resolver, host: str) -> list[str]:
    # System lookups cannot be given a time limit, so a slow one is left behind in its thread.
    answer: Future[list[str]] = Future()

    def look_up() -> None:
        try:
            answer.set_result(resolve(host))
        except Exception as error:
            answer.set_exception(error)

    Thread(target=look_up, daemon=True).start()
    try:
        return answer.result(max(timeout, 0))
    except TimeoutError as error:
        raise FetchError(Reason.TIMEOUT) from error
    except (OSError, UnicodeError) as error:
        raise FetchError(Reason.DNS_FAILED) from error
