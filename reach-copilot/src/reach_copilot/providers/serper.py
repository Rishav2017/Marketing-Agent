"""Google results from serper.dev."""

import re
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import structlog
from pydantic import BaseModel, SecretStr, ValidationError

from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.search import PAGE_SIZE, Freshness, SearchResult

SEARCH_URL = "https://google.serper.dev/search"
MAX_ANSWER_BYTES = 2_000_000
TIME_FILTERS = {Freshness.DAY: "qdr:d", Freshness.WEEK: "qdr:w"}

AGE = re.compile(r"(\d{1,3}) (minute|min|hour|day|week|month|year)s? ago", re.ASCII)
AGE_UNITS = {
    "minute": timedelta(minutes=1),
    "min": timedelta(minutes=1),
    "hour": timedelta(hours=1),
    "day": timedelta(days=1),
    "week": timedelta(weeks=1),
    "month": timedelta(days=30),
    "year": timedelta(days=365),
}

log = structlog.get_logger(__name__)


class Answer(BaseModel):
    # Required: an answer without it is a failure, not a search that found nothing.
    organic: list[Any]


class OrganicResult(BaseModel):
    title: str
    link: str
    snippet: str | None = None
    date: str | None = None


class SerperSearch:
    name = "serper"

    def __init__(self, api_key: SecretStr, *, transport: httpx2.BaseTransport | None = None):
        self._client = httpx2.Client(
            headers={"X-API-KEY": api_key.get_secret_value().strip()}, transport=transport
        )

    def search(
        self,
        query: str,
        *,
        freshness: Freshness = Freshness.ANY,
        page: int = 1,
        limit: int = PAGE_SIZE,
        timeout: float = 15,
    ) -> list[SearchResult]:
        body: dict[str, str | int | bool] = {
            "q": query,
            "num": PAGE_SIZE,
            "page": page,
            # Positions depend on the country, so always ask from the same one.
            "gl": "us",
            "hl": "en",
            "autocorrect": False,
        }
        if freshness in TIME_FILTERS:
            body["tbs"] = TIME_FILTERS[freshness]
        return self._results(self._post(body, timeout), page)[:limit]

    def _post(self, body: dict[str, str | int | bool], timeout: float) -> bytes:
        # The HTTP client limits each step; the deadline also stops an answer that trickles in.
        deadline = time.monotonic() + timeout
        content = bytearray()
        with self._client.stream("POST", SEARCH_URL, json=body, timeout=timeout) as response:
            response.raise_for_status()
            for part in response.iter_bytes():
                content += part
                if len(content) > MAX_ANSWER_BYTES:
                    raise ProviderError(self.name, "answer is too large")
                if time.monotonic() > deadline:
                    raise TimeoutError
        return bytes(content)

    def _results(self, content: bytes, page: int) -> list[SearchResult]:
        try:
            items = Answer.model_validate_json(content).organic[:PAGE_SIZE]
        except ValidationError:
            raise ProviderError(self.name, "answer is not valid") from None
        now = datetime.now(UTC)
        results = []
        for position, item in enumerate(items, start=(page - 1) * PAGE_SIZE + 1):
            try:
                found = OrganicResult.model_validate(item)
                result = SearchResult(
                    position=position,
                    title=found.title,
                    url=found.link,
                    snippet=found.snippet or "",
                    published_at=read_date(found.date, now),
                )
            except ValidationError:
                continue  # The others keep their positions.
            results.append(result)
        if len(results) < len(items):
            log.warning("search_results_skipped", count=len(items) - len(results))
        if items and not results:
            raise ProviderError(self.name, "answer has no valid results")
        return results


def read_date(text: str | None, now: datetime) -> datetime | None:
    """Read "3 days ago" or "Dec 20, 2026". Anything else means the date is unknown."""
    text = (text or "").strip()
    if age := AGE.fullmatch(text):
        return now - int(age[1]) * AGE_UNITS[age[2]]
    try:
        date = datetime.strptime(text, "%b %d, %Y").replace(tzinfo=UTC)
    except ValueError:
        return None
    return date if date <= now + timedelta(days=1) else None
