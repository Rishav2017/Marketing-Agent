"""Reads the sources an engine gave. They are untrusted text and are never opened."""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit

from reach_copilot.platforms import ADAPTERS
from reach_copilot.platforms.base import ThreadIdentity, ThreadLink

MAX_CITATIONS = 100
MAX_URL_LENGTH = 2048
UNSAFE_CHARACTERS = re.compile(r"[\s\x00-\x1f\x7f\\\ud800-\udfff]")


@dataclass(frozen=True)
class Source:
    url: str
    domain: str
    own_site: bool | None
    thread: ThreadIdentity | None


def read_sources(urls: Iterable[str], website: str | None) -> list[Source]:
    """The usable web links, without repeats, in the engine's order."""
    sources: dict[str, Source] = {}
    for url in urls:
        source = read_source(url, website)
        if source is not None:
            sources.setdefault(source.url, source)
    return list(sources.values())[:MAX_CITATIONS]


def read_source(url: str, website: str | None) -> Source | None:
    url = url.strip()
    if len(url) > MAX_URL_LENGTH or UNSAFE_CHARACTERS.search(url):
        return None
    domain = site_domain(url)
    parts = urlsplit(url) if domain else None
    if domain is None or parts is None or parts.scheme not in {"http", "https"}:
        return None
    if "@" in parts.netloc:
        return None
    thread = find_thread(url)
    if thread is not None:
        # One spelling for every link to a thread. It also leaves out people's usernames.
        url = thread.canonical_url
    else:
        # Engines add their own tracking tags, which would make one page look like several.
        query = "&".join(
            part for part in parts.query.split("&") if not part.lower().startswith("utm_")
        )
        url = urlunsplit((parts.scheme, parts.netloc.lower(), parts.path, query, ""))
    own_site = None if website is None else belongs_to(domain, website)
    return Source(url, domain, own_site, thread)


def find_thread(url: str) -> ThreadIdentity | None:
    for adapter in ADAPTERS.values():
        link = adapter.parse_thread_link(url)
        if isinstance(link, ThreadLink):
            return link.thread
    return None


def site_domain(address: str | None) -> str | None:
    """The host in lower case without "www.", from a web address or a bare domain."""
    if not address:
        return None
    try:
        host = urlsplit(address if "://" in address else f"https://{address}").hostname
    except ValueError:
        return None
    host = (host or "").removeprefix("www.").removesuffix(".")
    return host if "." in host and len(host) <= 253 else None


def belongs_to(domain: str, website: str) -> bool:
    return domain == website or domain.endswith(f".{website}")
