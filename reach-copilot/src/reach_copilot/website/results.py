"""What reading a website returns, and the limits it works within."""

from dataclasses import dataclass, field
from enum import StrEnum


class Reason(StrEnum):
    INVALID_ADDRESS = "invalid_address"
    PRIVATE_ADDRESS = "private_address"
    REDDIT = "reddit"
    DNS_FAILED = "dns_failed"
    CONNECTION_FAILED = "connection_failed"
    TLS_FAILED = "tls_failed"
    TIMEOUT = "timeout"
    OUT_OF_TIME = "out_of_time"
    BAD_RESPONSE = "bad_response"
    HTTP_ERROR = "http_error"
    TOO_MANY_REDIRECTS = "too_many_redirects"
    OFF_SITE = "off_site"
    ROBOTS_DISALLOWED = "robots_disallowed"
    ROBOTS_UNAVAILABLE = "robots_unavailable"
    NOT_HTML = "not_html"
    TOO_LARGE = "too_large"
    NO_TEXT = "no_text"
    DUPLICATE = "duplicate"
    NOT_USEFUL = "not_useful"
    PAGE_LIMIT = "page_limit"


MESSAGES = {
    Reason.INVALID_ADDRESS: "This is not a valid public website address.",
    Reason.PRIVATE_ADDRESS: "This address is not on the public internet.",
    Reason.REDDIT: "Reddit pages are never read by our servers.",
    Reason.DNS_FAILED: "This website name could not be found.",
    Reason.CONNECTION_FAILED: "The website did not accept a connection.",
    Reason.TLS_FAILED: "The website's security certificate could not be verified.",
    Reason.TIMEOUT: "The website took too long to answer.",
    Reason.OUT_OF_TIME: "The time allowed for this website ran out.",
    Reason.BAD_RESPONSE: "The website sent a response that could not be read.",
    Reason.HTTP_ERROR: "The website answered with an error.",
    Reason.TOO_MANY_REDIRECTS: "The page redirected too many times.",
    Reason.OFF_SITE: "The page redirects to a different website.",
    Reason.ROBOTS_DISALLOWED: "The website's robots.txt does not allow reading this page.",
    Reason.ROBOTS_UNAVAILABLE: "The website's robots.txt could not be read, so it was left alone.",
    Reason.NOT_HTML: "This is not a web page.",
    Reason.TOO_LARGE: "The page is too large.",
    Reason.NO_TEXT: "The page has no readable text. It may need JavaScript.",
    Reason.DUPLICATE: "This page was already read under another address.",
    Reason.NOT_USEFUL: "Sign-in, cart and file links are skipped.",
    Reason.PAGE_LIMIT: "The page limit for this website was reached.",
}


class FetchError(Exception):
    """A page could not be read, for a reason that is safe to show the customer."""

    def __init__(self, reason: Reason, message: str = "", *, status: int | None = None) -> None:
        self.reason = reason
        self.message = message or MESSAGES[reason]
        self.status = status
        super().__init__(self.message)


@dataclass(frozen=True)
class Limits:
    max_pages: int = 15
    max_page_bytes: int = 2_000_000  # after decompression
    request_timeout: float = 10  # seconds for one request, from DNS lookup to last byte
    total_timeout: float = 60
    max_redirects: int = 5
    max_crawl_delay: float = 5
    concurrency: int = 2

    def __post_init__(self) -> None:
        if min(self.max_pages, self.max_page_bytes, self.concurrency) < 1:
            raise ValueError("max_pages, max_page_bytes and concurrency must be at least 1")
        if min(self.request_timeout, self.total_timeout) <= 0:
            raise ValueError("Timeouts must be above 0")
        if min(self.max_redirects, self.max_crawl_delay) < 0:
            raise ValueError("max_redirects and max_crawl_delay cannot be negative")


@dataclass(frozen=True)
class Page:
    url: str  # after redirects
    title: str
    text: str


@dataclass(frozen=True)
class Problem:
    url: str
    reason: Reason
    message: str


@dataclass
class Website:
    pages: list[Page] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)
