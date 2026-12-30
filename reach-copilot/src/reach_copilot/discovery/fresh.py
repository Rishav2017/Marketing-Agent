"""The fresh scan: the organization's searches, limited to the past day and the past week.

Every search counts towards a monthly budget, and the two windows overlap. So for each query:

- The past day is searched every day.
- The past week is searched the first time, then once a week, and whenever the daily searches
  left a gap. In between, the daily searches have already covered those days, and in more
  depth: each gives ten places to one day instead of to seven. The weekly one catches threads
  that Google found late.
- When the week's page is at most half full, Google had nothing more to show. It then
  includes the past day, which is not searched as well.

That is at most 36 searches a month for each query, instead of 62. Each active subreddit adds one
search inside it for the past week, once a week: at most 5 a month. A scan also stops before it
touches the searches kept for this month's weekly ranking scans; see budget.py.

The places found here are places among recent results. They are never Google rankings.
"""

import time
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import structlog
from dramatiq import Broker
from sqlalchemy import delete, func, select, union
from sqlalchemy.orm import Session

from reach_copilot.discovery.budget import kept_for_ranking
from reach_copilot.discovery.fresh_models import FreshCheck
from reach_copilot.discovery.google import (
    google_is_set_up,
    google_search,
    research_is_set_up,
    research_search,
)
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.discovery.searches import (
    has_fresh_searches,
    organization_searches,
    ranking_searches,
    subreddit_searches,
)
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import JobContext, system_job, tracked_job
from reach_copilot.jobs.models import UNFINISHED, JobRun, RunStatus
from reach_copilot.jobs.runs import CLOCK, Run, RunFailed
from reach_copilot.models import Organization
from reach_copilot.notifications.outages import tell_if_down
from reach_copilot.profile.models import Competitor, Keyword, SearchQuery
from reach_copilot.profile.text import make_key
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.metered_search import (
    GoogleSearch,
    SearchBudgetUsedUp,
    SearchOutcome,
    SearchRateLimited,
)
from reach_copilot.providers.search import PAGE_SIZE, Freshness
from reach_copilot.providers.services import Service
from reach_copilot.scoring.jobs import scoring_afterwards
from reach_copilot.tenancy import ORGANIZATION, all_organizations_session, organization_session
from reach_copilot.threads.models import SearchFeed
from reach_copilot.threads.service import save_results

log = structlog.get_logger(__name__)

# In UTC. The scheduler uses it too.
DAILY_HOUR = 5
# 500 queries and 100 subreddits, the most an organization can have, at a few seconds each.
TIME_LIMIT_SECONDS = 60 * 60

# Half a day less than a week, so a scan that starts a little early still counts as due.
WEEK_LASTS = timedelta(days=6, hours=12)
# Daily scans are 24 hours apart. An answer from the cache can be 6 hours older.
LONGEST_DAY_GAP = timedelta(hours=30)
# Google often leaves a place or two empty, so only a clearly short page counts as complete.
COMPLETE_PAGE = PAGE_SIZE // 2

# Every organization shares the limit per second, so it passes quickly.
RATE_LIMIT_WAITS = (5, 15, 30)
FAILURES_IN_A_ROW = 3


@dataclass(frozen=True)
class PlannedSearch:
    query: str
    needs_week: bool
    needs_day: bool = True


# For the controls


def start_fresh_scan(broker: Broker, session: Session, started_by: uuid.UUID | None) -> JobRun:
    """Commit the session and start a scan, or return the one that is already going."""
    lock_scans(session)
    running = running_fresh_scan(session)
    if running is not None:
        session.commit()
        return running
    if not has_fresh_searches(session):
        raise ApiError(
            409, "nothing_to_search", "Add a keyword, a competitor or a search query first."
        )
    if not can_search(session):
        raise ApiError(
            409, "no_search_tool", "No Reddit search is connected yet. See Integrations."
        )
    return find_fresh_threads.start(broker, session, started_by)


def can_search(session: Session) -> bool:
    """Whether anything can look for fresh threads: a research tool, or else Google."""
    return google_is_set_up() or research_is_set_up(session)


def running_fresh_scan(session: Session) -> JobRun | None:
    """The scan that is waiting or working now. A lost one no longer counts."""
    return session.scalar(
        select(JobRun)
        .where(
            JobRun.kind == find_fresh_threads.name,
            JobRun.status.in_(UNFINISHED),
            JobRun.deadline_at > CLOCK,
        )
        .order_by(JobRun.created_at.desc())
        .limit(1)
    )


def last_fresh_scan_at(session: Session) -> datetime | None:
    """When a scan last finished successfully."""
    return session.scalar(
        select(func.max(JobRun.finished_at)).where(
            JobRun.kind == find_fresh_threads.name, JobRun.status == RunStatus.SUCCEEDED
        )
    )


# The jobs


@tracked_job(time_limit_seconds=TIME_LIMIT_SECONDS)
def find_fresh_threads(session: Session, run: Run) -> None:
    """Safe to repeat: finished searches come from the cache, and saving again adds nothing."""
    with scoring_afterwards(session):
        search_fresh_threads(session, run)


def search_fresh_threads(session: Session, run: Run) -> None:
    research = research_search(session)
    service = Service.RESEARCH_TOOLS if research else Service.GOOGLE_SEARCH
    google = research or google_search()
    now = datetime.now(UTC)
    planned = plan_searches(
        session, organization_searches(session), now, weekly=subreddit_searches(session).values()
    )
    kept = kept_for_ranking(len(ranking_searches(session)), now) if google_is_set_up() else 0
    session.commit()
    monthly = google.budget_of(run.organization_id)
    budget = max(monthly - kept, 0)

    searched = failures = 0
    last_error: ProviderError | None = None
    for search in planned:
        # Also stops this attempt if a newer one took over.
        run.report("searching", searched, len(planned))
        try:
            search_recent(session, google, run.organization_id, search, budget)
        except SearchBudgetUsedUp:
            raise RunFailed(
                "search_budget_used_up",
                "This month's searches for fresh threads are used up. The rest is kept for the"
                " weekly ranking scan. The threads found so far are saved."
                " New searches start on the first day of next month.",
            ) from None
        except ProviderError as error:
            # The next scan sees the gap and searches the whole week for this query.
            log.warning("fresh_search_failed", run_id=str(run.id), error=str(error))
            failures += 1
            last_error = error
            if failures == FAILURES_IN_A_ROW:
                raise unavailable(session, service, error) from None
        else:
            searched += 1
            failures = 0
    if last_error and not searched:
        raise unavailable(session, service, last_error)
    run.report("searching", searched, len(planned))


@system_job()
def start_daily_fresh_scans(context: JobContext, day: str) -> None:
    """Start today's scan for everyone who has something to search and has not paused."""
    due_since = datetime.fromisoformat(day).replace(hour=DAILY_HOUR, tzinfo=UTC)
    with all_organizations_session(context.engine) as session:
        searchable = union(
            *(
                select(model.organization_id).where(model.active)
                for model in (Keyword, Competitor, SearchQuery)
            )
        )
        organization_ids = session.scalars(
            select(Organization.id).where(
                Organization.id.not_in(
                    select(DiscoverySettings.organization_id).where(DiscoverySettings.paused)
                ),
                Organization.id.in_(searchable),
            )
        ).all()

    not_sent = 0
    for organization_id in organization_ids:
        with organization_session(context.engine, organization_id) as session:
            lock_scans(session)
            # This job can run again after a crash.
            if (
                had_daily_scan(session, due_since)
                or not has_fresh_searches(session)
                or not can_search(session)
            ):
                continue
            run = start_fresh_scan(context.broker, session, None)
            not_sent += run.status == RunStatus.FAILED
    if not_sent:
        raise RuntimeError(f"{not_sent} fresh scans could not be sent")  # Tries those again.


# The parts


def plan_searches(
    session: Session, queries: Iterable[str], now: datetime, weekly: Iterable[str] = ()
) -> list[PlannedSearch]:
    """Longest unchecked first, so a budget that is too small still reaches every query.

    `weekly` searches look only at the past week, and are left out until the next one is due.
    """
    by_key = {make_key(query): query for query in queries}
    only_weekly = {make_key(query): query for query in weekly if make_key(query) not in by_key}
    by_key |= only_weekly
    session.execute(delete(FreshCheck).where(FreshCheck.query_key.not_in(by_key)))
    checks = {check.query_key: check for check in session.scalars(select(FreshCheck))}
    never = datetime.min.replace(tzinfo=UTC)

    def last_checked(key: str) -> datetime:
        return checks[key].day_checked_at if key in checks else never

    planned = []
    for key in sorted(by_key, key=last_checked):
        check = checks.get(key)
        if key not in only_weekly:
            planned.append(PlannedSearch(by_key[key], needs_week=week_is_due(check, now)))
        elif check is None or week_is_over(check, now):
            planned.append(PlannedSearch(by_key[key], needs_week=True, needs_day=False))
    return planned


def week_is_due(check: FreshCheck | None, now: datetime) -> bool:
    return (
        check is None or week_is_over(check, now) or now - check.day_checked_at >= LONGEST_DAY_GAP
    )


def week_is_over(check: FreshCheck, now: datetime) -> bool:
    return now - check.week_checked_at >= WEEK_LASTS


def search_recent(
    session: Session,
    google: GoogleSearch,
    organization_id: uuid.UUID,
    search: PlannedSearch,
    budget: int,
) -> None:
    """Search one query and commit after each answer. The session must have nothing open."""
    week = None
    if search.needs_week:
        week = ask(google, organization_id, search.query, Freshness.WEEK, budget)
        save_answer(session, search.query, week)
        if not search.needs_day or is_complete(week):
            save_check(session, search.query, day=week.searched_at, week=week.searched_at)
            session.commit()
            return
        session.commit()
    today = ask(google, organization_id, search.query, Freshness.DAY, budget)
    save_answer(session, search.query, today)
    save_check(
        session, search.query, day=today.searched_at, week=week.searched_at if week else None
    )
    session.commit()


def ask(
    google: GoogleSearch,
    organization_id: uuid.UUID,
    query: str,
    freshness: Freshness,
    budget: int,
) -> SearchOutcome:
    for wait in RATE_LIMIT_WAITS:
        try:
            return google.search(organization_id, query, freshness, monthly_budget=budget)
        except SearchRateLimited:
            time.sleep(wait)
    return google.search(organization_id, query, freshness, monthly_budget=budget)


def is_complete(outcome: SearchOutcome) -> bool:
    """Whether Google showed everything it had. Counts results that are not threads too."""
    return max((result.position for result in outcome.results), default=0) <= COMPLETE_PAGE


def save_answer(session: Session, query: str, outcome: SearchOutcome) -> None:
    save_results(
        session,
        outcome.results,
        query=query,
        feed=SearchFeed.FRESH,
        checked_at=outcome.searched_at,
    )


def save_check(session: Session, query: str, *, day: datetime, week: datetime | None) -> None:
    key = make_key(query)
    check = session.scalar(select(FreshCheck).where(FreshCheck.query_key == key))
    if check is None:
        check = FreshCheck(query_key=key, day_checked_at=day, week_checked_at=week or day)
        session.add(check)
    check.day_checked_at = day
    check.week_checked_at = week or check.week_checked_at


def had_daily_scan(session: Session, since: datetime) -> bool:
    found = session.scalar(
        select(JobRun.id)
        .where(
            JobRun.kind == find_fresh_threads.name,
            JobRun.started_by.is_(None),
            JobRun.created_at >= since,
            JobRun.status != RunStatus.FAILED,
        )
        .limit(1)
    )
    return found is not None


def lock_scans(session: Session) -> None:
    """Let one request at a time start a fresh scan for an organization, until it commits."""
    key = f"fresh_scan:{session.info[ORGANIZATION]}"
    session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


def unavailable(session: Session, service: Service, error: ProviderError) -> RunFailed:
    tell_if_down(session, service, error)
    session.commit()
    if service == Service.RESEARCH_TOOLS:
        return RunFailed(
            "research_tools_unavailable",
            "The Reddit search is not answering. The threads found so far are saved."
            " Integrations shows its state.",
        )
    return RunFailed(
        "search_unavailable",
        "Google search is not answering. The threads found so far are saved."
        " Please try again later.",
    )
