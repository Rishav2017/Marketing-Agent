"""Threads found by ranking and fresh searches, and one added by link.

The links must look like Reddit's, or they are not recognized as threads. Their post IDs start
with "demo0" and have ten characters, far more than Reddit has reached, so they lead nowhere.
"""

from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.demo.base import Demo
from reach_copilot.demo.profile import (
    FOUNDERS,
    FREELANCE,
    HELPDESK,
    REMOTE,
    SMALL_TEAMS,
    TOOLS,
)
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.discovery.ranking import save_ranking
from reach_copilot.providers.metered_search import SearchOutcome
from reach_copilot.providers.search import SearchResult
from reach_copilot.threads.models import SearchFeed, Thread, ThreadStatus
from reach_copilot.threads.service import add_by_link, save_results


@dataclass(frozen=True)
class Sample:
    number: int
    subreddit: str
    title: str
    snippet: str
    posted: timedelta  # how long ago

    @property
    def url(self) -> str:
        return f"https://www.reddit.com/r/{self.subreddit}/comments/demo0{self.number:05}/"


def days(number: float) -> timedelta:
    return timedelta(days=number)


SAMPLES = {
    sample.number: sample
    for sample in (
        Sample(1, SMALL_TEAMS, "Best shared inbox for a team of five?",
               "We keep answering the same customer twice. What do you use?", days(400)),
        Sample(2, SMALL_TEAMS, "Demo Rival One got too expensive, what now?",
               "The price went up again. We only need assignments and notes.", days(210)),
        Sample(3, FOUNDERS, "How did you set up support email for your first customers?",
               "Right now everything lands in my own mailbox.", days(150)),
        Sample(4, HELPDESK, "Demo Rival One vs Demo Rival Two for a small help desk",
               "Has anyone used both? Reporting matters less than speed.", days(320)),
        Sample(5, FREELANCE, "Do you share a mailbox with your assistant?",
               "I do not want to give away my password.", days(95)),
        Sample(6, TOOLS, "Which team email software do you actually like?",
               "Looking for honest opinions, not a list.", days(60)),
        Sample(7, SMALL_TEAMS, "Two of us replied to the same customer today",
               "How do you avoid this without a big help desk tool?", timedelta(hours=7)),
        Sample(8, REMOTE, "Handing over support between time zones",
               "Half of our open emails get lost at the handover.", timedelta(hours=15)),
        Sample(9, FOUNDERS, "Switching away from Demo Rival Two this month",
               "We need something simpler. Which questions should I ask?", days(3)),
        Sample(10, HELPDESK, "Saved replies: useful or lazy?",
               "Customers say our answers sound like a robot.", days(5)),
        Sample(11, REMOTE, "Small win: our inbox is empty for the first time", "", days(2)),
    )
}  # fmt: skip

RANKING_CHECK = "best shared inbox reddit"
RIVAL_CHECK = "Demo Rival One alternative reddit"

# Query, feed, how long ago it ran, and the threads it found, best place first.
SEARCHES = (
    (RANKING_CHECK, SearchFeed.RANKING, days(15), (6, 1, 3)),
    (RANKING_CHECK, SearchFeed.RANKING, days(8), (1, 6, 3)),
    (RANKING_CHECK, SearchFeed.RANKING, days(1), (1, 3, 6, 5)),
    (RIVAL_CHECK, SearchFeed.RANKING, days(15), (4, 2)),
    (RIVAL_CHECK, SearchFeed.RANKING, days(8), (4, 2)),
    (RIVAL_CHECK, SearchFeed.RANKING, days(1), (2, 4)),
    (RIVAL_CHECK, SearchFeed.FRESH, days(1), (9, 2)),
    (RANKING_CHECK, SearchFeed.FRESH, timedelta(hours=2), (7, 8, 9, 10, 11)),
)
STATUSES = {2: ThreadStatus.SAVED, 7: ThreadStatus.SAVED, 11: ThreadStatus.DISMISSED}
ADDED_LINK = Sample(12, SMALL_TEAMS, "", "", days(0)).url


def sample_threads(session: Session) -> dict[int, Thread]:
    """The saved threads by the number of their sample."""
    threads = {thread.external_id: thread for thread in session.scalars(select(Thread))}
    found = {number: threads.get(f"demo0{number:05}") for number in SAMPLES}
    return {number: thread for number, thread in found.items() if thread}


def add(demo: Demo) -> None:
    # Scheduled scans would mix other threads with these, and could cost money.
    demo.session.add(DiscoverySettings(paused=True))
    for query, feed, ago, numbers in SEARCHES:
        results = [
            SearchResult(
                position=position,
                title=f"[Demo] {SAMPLES[number].title}",
                url=SAMPLES[number].url,
                snippet=f"Demo data. {SAMPLES[number].snippet}",
                published_at=demo.now - SAMPLES[number].posted,
            )
            for position, number in enumerate(numbers, 1)
        ]
        checked_at = demo.now - ago
        if feed is SearchFeed.RANKING:
            # Also keeps the history of positions and notices who is new on the first page.
            outcome = SearchOutcome(results=results, searched_at=checked_at, from_cache=False)
            save_ranking(demo.session, query, outcome)
        else:
            save_results(demo.session, results, query=query, feed=feed, checked_at=checked_at)
    threads = sample_threads(demo.session)
    for number, status in STATUSES.items():
        threads[number].status = status
    add_by_link(demo.session, ADDED_LINK, now=demo.now)
