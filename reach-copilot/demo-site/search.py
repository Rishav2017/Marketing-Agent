"""What "Google" finds in the demo: a few made-up threads, the same ones on every scan."""

from datetime import UTC, datetime, timedelta
from typing import Any

from reach_copilot.providers.fakes import WINDOWS, FakeSearch
from reach_copilot.providers.search import Freshness, SearchResult

# Community, age in hours, title, snippet. The stand-in AI rates threads about an inbox highly.
THREADS = [
    (
        "reachdemo_tools",
        5,
        "Which shared inbox works for three people?",
        "We share one login today and lose track of who answered.",
    ),
    (
        "reachdemo_smallteams",
        11,
        "Our support inbox is a mess every Monday",
        "Sixty emails wait after each weekend. How do you sort them?",
    ),
    (
        "reachdemo_founders",
        20,
        "When did you move from Gmail to a team inbox?",
        "I still answer everything myself. At what size did you change?",
    ),
    (
        "reachdemo_helpdesk",
        52,
        "Do you assign every email in the inbox to one person?",
        "Some of us like it and some find it slow. What works for you?",
    ),
    (
        "reachdemo_remote",
        90,
        "How long do customers wait for your first answer?",
        "We are in three time zones and want to promise a time.",
    ),
    (
        "reachdemo_smallteams",
        130,
        "What do you write in an out-of-office message?",
        "Looking for a friendly one for the holidays.",
    ),
]


class DemoSearch(FakeSearch):
    def search(
        self, query: str, *, freshness: Freshness = Freshness.ANY, page: int = 1, **options: Any
    ) -> list[SearchResult]:
        """The threads of the communities that the query names, or all if it names none."""
        now, window = datetime.now(UTC), WINDOWS.get(freshness)
        found = [
            (number, thread)
            for number, thread in enumerate(THREADS, start=1)
            if ("r/" not in query or f"r/{thread[0]}" in query)
            and (window is None or timedelta(hours=thread[1]) < window)
        ]
        if page > 1:
            return []
        return [
            SearchResult(
                position=position,
                title=f"[Demo] {title}",
                url=f"https://www.reddit.com/r/{community}/comments/demo10000{number}/demo_thread/",
                snippet=f"Demo data. {snippet}",
                published_at=now - timedelta(hours=hours),
            )
            for position, (number, (community, hours, title, snippet)) in enumerate(found, start=1)
        ]
