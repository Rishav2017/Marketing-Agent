"""Reads the most useful pages of one website, politely and within limits."""

import time
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

import httpx2
from bs4.exceptions import ParserRejectedMarkup

from reach_copilot.website.addresses import parse_url
from reach_copilot.website.content import page_links, page_text, page_title, parse_html
from reach_copilot.website.fetch import USER_AGENT, Fetcher, Network
from reach_copilot.website.links import is_skipped, page_key, site_of, usefulness
from reach_copilot.website.results import FetchError, Limits, Page, Problem, Reason, Website
from reach_copilot.website.robots import Robots, parse_robots

MAX_KNOWN_LINKS = 500


def read_website(
    address: str, *, limits: Limits | None = None, network: Network | None = None
) -> Website:
    """Reads a website typed by a customer. Failures are returned as problems, not raised."""
    try:
        starts = start_urls(address)
    except FetchError as error:
        shown = address.strip().rpartition("@")[2]  # never repeat a password
        return Website(problems=[Problem(shown, error.reason, error.message)])
    return SiteReader(starts, limits or Limits(), network or Network()).read()


def start_urls(address: str) -> list[httpx2.URL]:
    """Tries https, then http, when the customer did not say which."""
    address = address.strip()
    if "://" in address:
        return [parse_url(address)]
    return [parse_url(f"https://{address}"), parse_url(f"http://{address}")]


class SiteReader:
    def __init__(self, starts: list[httpx2.URL], limits: Limits, network: Network) -> None:
        self.starts = starts
        self.site = site_of(starts[0])
        self.limits = limits
        self.fetcher = Fetcher(limits, network)
        self.website = Website()
        self.waiting: dict[str, httpx2.URL] = {}
        self.known: set[str] = set()
        self.read_keys: set[str] = set()
        self.robots: dict[str, Robots | FetchError] = {}
        self.robots_lock = Lock()
        self.pace_lock = Lock()
        self.crawl_delay = 0.0
        self.last_request = float("-inf")

    def read(self) -> Website:
        requests = 1
        for start in self.starts:
            outcome = self._read_page(start)
            if not (isinstance(outcome, FetchError) and outcome.reason is Reason.CONNECTION_FAILED):
                break
        self.known.add(page_key(start))
        self._keep(start, outcome)
        if isinstance(outcome, FetchError):
            return self.website
        self._add_links([start.join("/")])

        with ThreadPoolExecutor(self.limits.concurrency) as workers:
            while (
                self.waiting and requests < self.limits.max_pages and not self.fetcher.out_of_time()
            ):
                size = min(self.limits.concurrency, self.limits.max_pages - requests)
                keys = sorted(self.waiting, key=lambda key: usefulness(self.waiting[key]))[:size]
                batch = [self.waiting.pop(key) for key in keys]
                for url, outcome in zip(batch, workers.map(self._read_page, batch), strict=True):
                    self._keep(url, outcome)
                    if not _was_never_sent(outcome):
                        requests += 1

        unread = Reason.OUT_OF_TIME if self.fetcher.out_of_time() else Reason.PAGE_LIMIT
        for url in self.waiting.values():
            self._add_problem(url, FetchError(unread))
        return self.website

    def _read_page(self, url: httpx2.URL) -> tuple[Page, list[httpx2.URL]] | FetchError:
        try:
            response = self.fetcher.get(url, before_request=self._before_page)
        except FetchError as error:
            return error
        try:
            soup = parse_html(response.body, response.charset)
        except FetchError as error:
            return error
        except ParserRejectedMarkup:
            return FetchError(Reason.BAD_RESPONSE)
        page = Page(str(response.url), page_title(soup), page_text(soup))
        return page, page_links(soup, response.url)

    def _keep(self, url: httpx2.URL, outcome: tuple[Page, list[httpx2.URL]] | FetchError) -> None:
        if isinstance(outcome, FetchError):
            self._add_problem(url, outcome)
            return
        page, links = outcome
        key = page_key(httpx2.URL(page.url))
        if key in self.read_keys:
            self._add_problem(url, FetchError(Reason.DUPLICATE))
            return
        self.read_keys.add(key)
        self.known.add(key)
        self.waiting.pop(key, None)
        if page.text:
            self.website.pages.append(page)
        else:
            self._add_problem(url, FetchError(Reason.NO_TEXT))
        self._add_links(links)

    def _add_links(self, links: list[httpx2.URL]) -> None:
        for url in links:
            key = page_key(url)
            if site_of(url) != self.site or key in self.known:
                continue
            if len(self.known) >= MAX_KNOWN_LINKS:
                return
            self.known.add(key)
            if is_skipped(url):
                self._add_problem(url, FetchError(Reason.NOT_USEFUL))
            else:
                self.waiting[key] = url

    def _add_problem(self, url: httpx2.URL, error: FetchError) -> None:
        self.website.problems.append(Problem(str(url), error.reason, error.message))

    def _before_page(self, url: httpx2.URL) -> None:
        if site_of(url) != self.site:
            message = f"The page redirects to a different website, {url.host}."
            raise FetchError(Reason.OFF_SITE, message)
        if not self._robots_for(url).allows(url.raw_path.decode("ascii")):
            raise FetchError(Reason.ROBOTS_DISALLOWED)
        self._wait_turn(url)

    def _robots_for(self, url: httpx2.URL) -> Robots:
        address = url.join("/robots.txt")
        with self.robots_lock:
            robots = self.robots.get(str(address))
            if robots is None:
                robots = self._fetch_robots(address)
                self.robots[str(address)] = robots
        if isinstance(robots, FetchError):
            raise FetchError(robots.reason, robots.message)
        return robots

    def _fetch_robots(self, address: httpx2.URL) -> Robots | FetchError:
        """A missing robots.txt allows everything. A broken one allows nothing."""
        try:
            response = self.fetcher.get(address, before_request=self._wait_turn, html_only=False)
        except FetchError as error:
            missing = error.status is not None and 400 <= error.status < 500
            if (missing and error.status != 429) or error.reason is Reason.TOO_MANY_REDIRECTS:
                return Robots()
            if error.reason in (Reason.HTTP_ERROR, Reason.TOO_LARGE, Reason.BAD_RESPONSE):
                return FetchError(Reason.ROBOTS_UNAVAILABLE)
            return error
        robots = parse_robots(response.body.decode("utf-8", "replace"), USER_AGENT.split("/")[0])
        delay = min(robots.crawl_delay, self.limits.max_crawl_delay)
        self.crawl_delay = max(self.crawl_delay, delay)
        return robots

    def _wait_turn(self, _url: httpx2.URL) -> None:
        with self.pace_lock:
            now = time.monotonic()
            turn = max(now, self.last_request + self.crawl_delay)
            if turn >= self.fetcher.deadline:
                raise FetchError(Reason.OUT_OF_TIME)
            self.last_request = turn
        time.sleep(turn - now)


def _was_never_sent(outcome: object) -> bool:
    return isinstance(outcome, FetchError) and outcome.reason in (
        Reason.ROBOTS_DISALLOWED,
        Reason.OUT_OF_TIME,
    )
