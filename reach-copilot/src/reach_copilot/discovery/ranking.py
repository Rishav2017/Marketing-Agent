"""The ranking scan: where Reddit threads stand on Google's first page.

Each search is saved and committed by itself, so a scan that stops early keeps what it found.
A restarted scan begins with the searches it had not done. The others come from the search
cache, and saving the same answer again changes nothing.
"""

import uuid
from datetime import UTC, datetime

import structlog
from dramatiq import Broker
from sqlalchemy import func, select, union
from sqlalchemy.orm import Session

from reach_copilot.discovery.google import google_is_set_up, google_search
from reach_copilot.discovery.models import DiscoverySettings, RankingSearch
from reach_copilot.discovery.searches import (
    organization_searches,
    ranking_searches,
    threads_with_a_reply,
)
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import MAX_RETRIES, JobContext, system_job, tracked_job
from reach_copilot.jobs.models import UNFINISHED, JobRun
from reach_copilot.jobs.runs import Run, RunFailed
from reach_copilot.notifications.outages import tell_if_down
from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import LinkProblem, Platform
from reach_copilot.profile.models import Competitor, Keyword, SearchQuery
from reach_copilot.profile.text import make_key
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.metered_search import SearchBudgetUsedUp, SearchOutcome
from reach_copilot.providers.search import PAGE_SIZE
from reach_copilot.providers.services import Service
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.scoring.jobs import scoring_afterwards
from reach_copilot.tenancy import ORGANIZATION, all_organizations_session, organization_session
from reach_copilot.threads.models import SearchFeed, Thread, ThreadFinding, ThreadPositionCheck
from reach_copilot.threads.service import (
    lock_threads,
    refresh_google_positions,
    save_results,
    saved_threads,
)

log = structlog.get_logger(__name__)

# Hundreds of slow searches take a while. A scan that is cut off continues where it stopped.
TIME_LIMIT_SECONDS = 30 * 60
# Then the search service is probably down or refusing us, so more tries would be wasted.
MAX_FAILURES_IN_A_ROW = 5


class SearchesUnfinished(Exception):
    """Some searches failed for now. The queue runs the scan again after a while."""


@tracked_job(time_limit_seconds=TIME_LIMIT_SECONDS)
def scan_rankings(session: Session, run: Run) -> None:
    with scoring_afterwards(session):
        search_rankings(session, run)


def search_rankings(session: Session, run: Run) -> None:
    searches = least_recent_first(session, ranking_searches(session))
    own = {make_key(query) for query in organization_searches(session)}
    attempt = session.scalar(select(JobRun.attempts).where(JobRun.id == run.id)) or 1
    session.commit()  # Hold no transaction, and so no lock, while waiting for Google.

    organization_id: uuid.UUID = session.info[ORGANIZATION]
    failures: list[ProviderError] = []
    in_a_row = 0
    answered = False  # by Google itself, not from the cache
    for done, query in enumerate(searches):
        run.report("searching_google", done, len(searches))
        try:
            outcome = google_search().search(organization_id, query)
        except SearchBudgetUsedUp:
            raise RunFailed(
                "search_budget_used_up",
                "This month's Google searches are used up. Everything found so far is saved.",
            ) from None
        except ProviderError as error:
            log.warning("ranking_search_failed", error=str(error))
            failures.append(error)
            in_a_row += 1
            if in_a_row == MAX_FAILURES_IN_A_ROW:
                break
            continue
        in_a_row = 0
        answered = answered or not outcome.from_cache
        if make_key(query) not in own:
            outcome = without_new_threads(session, outcome)
        save_ranking(session, query, outcome)
        session.commit()

    if not failures:
        return
    if attempt <= MAX_RETRIES and any(error.retryable for error in failures):
        raise SearchesUnfinished
    if in_a_row == MAX_FAILURES_IN_A_ROW or not answered:
        tell_if_down(session, Service.GOOGLE_SEARCH, failures[-1])
        session.commit()
    raise RunFailed(
        "searches_failed",
        "Google did not answer some of the searches. Everything found so far is saved.",
    )


def without_new_threads(session: Session, outcome: SearchOutcome) -> SearchOutcome:
    """For a search people paused or removed: it only follows threads they already have."""
    adapter = get_adapter(Platform.REDDIT)
    ids = {}
    for result in outcome.results:
        link = adapter.parse_thread_link(result.url)
        if not isinstance(link, LinkProblem):
            ids[result.position] = link.thread.external_id
    known = saved_threads(session, Platform.REDDIT, set(ids.values()))
    results = [result for result in outcome.results if ids.get(result.position) in known]
    return outcome.model_copy(update={"results": results})


def least_recent_first(session: Session, searches: list[str]) -> list[str]:
    """So that a scan that keeps stopping early still gets to every search in turn."""
    checked = {
        search.query_key: search.last_checked_at
        for search in session.scalars(select(RankingSearch))
    }
    never = datetime.min.replace(tzinfo=UTC)
    return sorted(searches, key=lambda query: checked.get(make_key(query), never))


def save_ranking(session: Session, query: str, outcome: SearchOutcome) -> None:
    """Save one successful search: its threads, their places and who left the first page.

    Does not commit. An answer that is already saved, or older than the saved one, is ignored.
    """
    key, checked_at = make_key(query), outcome.searched_at
    lock_threads(session)
    search = session.scalar(
        select(RankingSearch)
        .where(RankingSearch.query_key == key)
        .execution_options(populate_existing=True)
    )
    if search is not None and search.last_checked_at >= checked_at:
        return

    findings = (
        select(ThreadFinding)
        .where(ThreadFinding.feed == SearchFeed.RANKING, ThreadFinding.query_key == key)
        .execution_options(populate_existing=True)
    )
    ranked_before = {
        finding.thread_id for finding in session.scalars(findings) if finding.position is not None
    }
    first_page = [result for result in outcome.results if result.position <= PAGE_SIZE]
    saved = save_results(
        session, first_page, query=query, feed=SearchFeed.RANKING, checked_at=checked_at
    )
    found = {thread.id: thread for thread in (*saved.new, *saved.known)}
    add_missed_replies(session, key, query, checked_at)

    left = []
    for finding in session.scalars(findings).all():
        if finding.thread_id not in found:
            finding.position = None
            finding.last_checked_at = checked_at
            left.append(finding.thread_id)
        session.add(
            ThreadPositionCheck(
                finding_id=finding.id, checked_at=checked_at, position=finding.position
            )
        )
    session.flush()
    refresh_google_positions(
        session, session.scalars(select(Thread).where(Thread.id.in_(left))).all()
    )

    if search is None:
        # Nobody knows how long these threads have been there, so none counts as new.
        session.add(RankingSearch(query_key=key, last_checked_at=checked_at))
    else:
        search.last_checked_at = checked_at
        for thread_id, thread in found.items():
            if thread_id not in ranked_before:
                thread.entered_top_ten_at = checked_at
                thread.entered_top_ten_query = query
    session.flush()


def add_missed_replies(session: Session, key: str, query: str, checked_at: datetime) -> None:
    """Also measure the threads we replied in that so far only fresh scans found with this search.

    Without a ranking finding, a thread that is not on the first page would look never checked.
    """
    ranked = select(ThreadFinding.thread_id).where(
        ThreadFinding.feed == SearchFeed.RANKING, ThreadFinding.query_key == key
    )
    missed = select(ThreadFinding.thread_id).where(
        ThreadFinding.feed == SearchFeed.FRESH,
        ThreadFinding.query_key == key,
        ThreadFinding.thread_id.in_(threads_with_a_reply()),
        ThreadFinding.thread_id.not_in(ranked),
    )
    for thread_id in session.scalars(missed).all():
        session.add(
            ThreadFinding(
                thread_id=thread_id,
                feed=SearchFeed.RANKING,
                query=query,
                query_key=key,
                position=None,
                first_seen_at=checked_at,
                last_checked_at=checked_at,
            )
        )
    session.flush()


def start_ranking_scan(broker: Broker, session: Session, started_by: uuid.UUID | None) -> JobRun:
    """Start a scan, or return the one that is already running. Commits the session.

    It does not look at whether discovery is paused: the schedule and discovery/router.py do.
    """
    if not ranking_searches(session):
        raise ApiError(409, "nothing_to_search", "Add a keyword, competitor or search query first.")
    if not google_is_set_up():
        raise ApiError(
            409, "no_google_search", "Rankings need Google search, and it is not set up."
        )
    lock_ranking_scans(session)
    running = running_ranking_scan(session)
    if running is not None:
        session.commit()
        return running
    return scan_rankings.start(broker, session, started_by)


def lock_ranking_scans(session: Session) -> None:
    """Held until the new run is committed, so two clicks cannot start two scans."""
    key = f"ranking_scan:{session.info[ORGANIZATION]}"
    session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


def running_ranking_scan(session: Session) -> JobRun | None:
    """The scan that is waiting or working now, if any."""
    return session.scalar(
        select(JobRun)
        .where(
            JobRun.kind == scan_rankings.name,
            JobRun.status.in_(UNFINISHED),
            JobRun.deadline_at > func.clock_timestamp(),
        )
        .order_by(JobRun.created_at.desc())
        .limit(1)
    )


def last_ranking_check(session: Session) -> datetime | None:
    """When Google last answered one of the searches, also in a scan that stopped early."""
    return session.scalar(select(func.max(RankingSearch.last_checked_at)))


@system_job()
def start_weekly_ranking_scans(context: JobContext, week: str) -> None:
    """Start a scan for each organization that has something to search and is not paused."""
    if not google_is_set_up():
        return
    monday = datetime.strptime(f"{week}-1", "%G-W%V-%u").replace(tzinfo=UTC)
    with all_organizations_session(context.engine) as session:
        paused = select(DiscoverySettings.organization_id).where(DiscoverySettings.paused)
        has_terms = union(
            *(
                select(model.organization_id).where(
                    model.active, model.organization_id.not_in(paused)
                )
                for model in (SearchQuery, Keyword, Competitor)
            ),
            select(PublishedReply.organization_id).where(
                PublishedReply.organization_id.not_in(paused)
            ),
        )
        organization_ids = session.scalars(has_terms).all()
    for organization_id in organization_ids:
        with organization_session(context.engine, organization_id) as session:
            # This job can run twice. Only scheduled scans have nobody who started them.
            already = session.scalar(
                select(JobRun.id)
                .where(
                    JobRun.kind == scan_rankings.name,
                    JobRun.started_by.is_(None),
                    JobRun.created_at >= monday,
                )
                .limit(1)
            )
            # Every query built from their terms may have been removed.
            if already is None and ranking_searches(session):
                start_ranking_scan(context.broker, session, None)
