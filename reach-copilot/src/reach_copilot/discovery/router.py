"""The controls of discovery: its state, pausing it, and starting a scan by hand.

What it searches for is changed through the lists in profile/router.py.
"""

import enum
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

import structlog
from dramatiq import Broker
from fastapi import Request
from pydantic import BaseModel, ConfigDict
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import (
    Action,
    DiscoverySwitched,
    ScanStarted,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record
from reach_copilot.discovery.budget import kept_for_ranking
from reach_copilot.discovery.fresh import (
    can_search,
    find_fresh_threads,
    last_fresh_scan_at,
    lock_scans,
    running_fresh_scan,
    start_fresh_scan,
)
from reach_copilot.discovery.google import google_is_set_up
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.discovery.ranking import (
    last_ranking_check,
    lock_ranking_scans,
    running_ranking_scan,
    scan_rankings,
    start_ranking_scan,
)
from reach_copilot.discovery.searches import (
    organization_searches,
    ranking_searches,
    subreddit_searches,
)
from reach_copilot.errors import ApiError
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.router import JobRunView
from reach_copilot.jobs.runs import fail_overdue
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.service import lock_profile
from reach_copilot.providers.metered_search import searches_used, start_of_next_month
from reach_copilot.usage.limits import limit_for
from reach_copilot.usage.meters import Meter

log = structlog.get_logger(__name__)

router = organization_router("/discovery", tags=["discovery"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanManage = Annotated[Access, allow(Permission.MANAGE_DISCOVERY)]


class ScanKind(enum.StrEnum):
    RANKING = "ranking"
    FRESH = "fresh"


@dataclass(frozen=True)
class Scan:
    job: str
    lock: Callable[[Session], None]
    running: Callable[[Session], JobRun | None]
    last_at: Callable[[Session], datetime | None]
    start: Callable[[Broker, Session, UUID | None], JobRun]
    can_search: Callable[[Session], bool]


SCANS = {
    ScanKind.RANKING: Scan(
        scan_rankings.name,
        lock_ranking_scans,
        running_ranking_scan,
        last_ranking_check,
        start_ranking_scan,
        lambda _session: google_is_set_up(),
    ),
    ScanKind.FRESH: Scan(
        find_fresh_threads.name,
        lock_scans,
        running_fresh_scan,
        last_fresh_scan_at,
        start_fresh_scan,
        can_search,
    ),
}


class ScanState(BaseModel):
    # False while nothing is set up that could do this scan's searches.
    can_search: bool
    # Ranking: when Google last answered a search. Fresh: when a scan last succeeded.
    last_scan_at: datetime | None
    # Follow it with GET /job-runs/{id}/events.
    running: JobRunView | None
    # The newest scan that is over, also if it failed.
    last_run: JobRunView | None


class SearchBudget(BaseModel):
    """Google searches in this calendar month (UTC)."""

    monthly: int
    # None if they cannot be counted at the moment.
    left: int | None
    # The part of `left` that fresh scans leave for the weekly ranking scans.
    kept_for_ranking: int
    resets_at: datetime


class SubredditSearch(BaseModel):
    subreddit: str
    query: str


class DiscoveryState(BaseModel):
    paused: bool
    # How many searches each scan runs now. A ranking scan adds a few for threads we replied in.
    searches: int
    # Besides those, fresh scans run each of these once a week. One for each active subreddit.
    subreddit_searches: list[SubredditSearch]
    ranking: ScanState
    fresh: ScanState
    budget: SearchBudget


class DiscoveryChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    paused: bool


def is_paused(session: Session) -> bool:
    return bool(session.scalar(select(DiscoverySettings.paused)))


def scan_state(session: Session, scan: Scan) -> ScanState:
    running = scan.running(session)
    last_run = session.scalar(
        select(JobRun)
        .where(JobRun.kind == scan.job, JobRun.finished_at.is_not(None))
        .order_by(JobRun.finished_at.desc())
        .limit(1)
    )
    return ScanState(
        can_search=scan.can_search(session),
        last_scan_at=scan.last_at(session),
        running=JobRunView.of(running) if running else None,
        last_run=JobRunView.of(last_run) if last_run else None,
    )


def search_budget(access: Access, request: Request) -> SearchBudget:
    now = datetime.now(UTC)
    monthly = limit_for(access.session, Meter.SEARCHES)
    try:
        used = searches_used(request.app.state.limits_redis, access.organization_id, now)
        left = max(monthly - used, 0)
    except RedisError as error:
        log.warning("searches_not_counted", reason=type(error).__name__)
        left = None
    return SearchBudget(
        monthly=monthly,
        left=left,
        kept_for_ranking=kept_for_ranking(len(ranking_searches(access.session)), now)
        if google_is_set_up()
        else 0,
        resets_at=start_of_next_month(now),
    )


def discovery_state(access: Access, request: Request) -> DiscoveryState:
    session = access.session
    searches = len(organization_searches(session))
    return DiscoveryState(
        paused=is_paused(session),
        searches=searches,
        subreddit_searches=[
            SubredditSearch(subreddit=name, query=query)
            for name, query in subreddit_searches(session).items()
        ],
        ranking=scan_state(session, SCANS[ScanKind.RANKING]),
        fresh=scan_state(session, SCANS[ScanKind.FRESH]),
        budget=search_budget(access, request),
    )


@router.get("")
def read_discovery(access: CanView, request: Request) -> DiscoveryState:
    fail_overdue(access.session)
    return discovery_state(access, request)


@router.patch("")
def pause_or_resume(body: DiscoveryChanges, access: CanManage, request: Request) -> DiscoveryState:
    """While paused, no scan starts, by schedule or by hand. One that is running finishes."""
    session = access.session
    lock_profile(session)  # Two requests at once must not both add the row.
    if is_paused(session) != body.paused:
        settings = session.scalar(select(DiscoverySettings))
        if settings is None:
            settings = DiscoverySettings()
            session.add(settings)
        settings.paused = body.paused
        action = Action.DISCOVERY_PAUSED if body.paused else Action.DISCOVERY_RESUMED
        record(access, action, organization(access), DiscoverySwitched())
    session.commit()
    return discovery_state(access, request)


scan_limit = paid_limit("discovery-scans", 10, Permission.MANAGE_DISCOVERY)


@router.post("/scans/{kind}", status_code=202, dependencies=[scan_limit])
def start_scan(kind: ScanKind, access: CanManage, request: Request) -> JobRunView:
    """Scan now. Refused with 409 `discovery_paused`, `already_running` or `nothing_to_search`,
    or because nothing is set up to search with."""
    session, scan = access.session, SCANS[kind]
    if is_paused(session):
        raise ApiError(409, "discovery_paused", "Discovery is paused. Resume it to scan.")
    scan.lock(session)  # So that of two clicks at once, the second sees the first one's scan.
    if scan.running(session) is not None:
        raise ApiError(409, "already_running", "This scan is already running.")
    # Saved by `start`, together with the run.
    record(access, Action.SCAN_STARTED, organization(access), ScanStarted(kind=kind.value))
    return JobRunView.of(scan.start(request.app.state.broker, session, access.user.id))


def organization(access: Access) -> Target:
    return Target(TargetType.ORGANIZATION, access.organization_id)
