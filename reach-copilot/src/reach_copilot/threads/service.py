"""Saving threads. These functions never commit: the caller does.

Saves for one organization take turns until they commit, so repeats cannot slip in between.
Commit after each batch, and never hold a batch open while waiting for a search.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.models import OrganizationMember, Role
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import LinkProblem, Platform, ThreadIdentity
from reach_copilot.profile.text import make_key
from reach_copilot.providers.search import SearchResult
from reach_copilot.tenancy import ORGANIZATION
from reach_copilot.threads.models import (
    SearchFeed,
    Thread,
    ThreadFinding,
    ThreadPositionCheck,
    ThreadStatus,
)
from reach_copilot.threads.text import (
    MAX_SNIPPET_LENGTH,
    MAX_TITLE_LENGTH,
    better_text,
    clean,
)

# Rankings are checked weekly. A place not confirmed for two checks, for example because its
# query was removed, no longer counts once another query has a newer one.
POSITION_LIFETIME = timedelta(days=14)
# Dates without a time zone can look up to a day ahead. Anything later is a misread date.
MAX_DATE_AHEAD = timedelta(days=1)


@dataclass(frozen=True)
class SavedResults:
    # In the order of the search results.
    new: list[Thread]
    known: list[Thread]
    # Results that do not lead to a thread.
    ignored: int


def save_results(
    session: Session,
    results: Iterable[SearchResult],
    *,
    query: str,
    feed: SearchFeed,
    checked_at: datetime,
    platform: Platform = Platform.REDDIT,
) -> SavedResults:
    """Save what one search returned. Repeating it, even at the same moment, changes nothing.

    `checked_at` is when the search ran. A cached or late batch never replaces newer facts.
    """
    if checked_at.tzinfo is None:
        raise ValueError("checked_at must include a time zone")

    # Both by external id. Each thread's results are in order, best place first.
    links: dict[str, ThreadIdentity] = {}
    copies: dict[str, list[SearchResult]] = {}
    ignored = 0
    for result in sorted(results, key=lambda result: result.position):
        link = get_adapter(platform).parse_thread_link(result.url)
        if isinstance(link, LinkProblem):
            ignored += 1
            continue
        external_id = link.thread.external_id
        copies.setdefault(external_id, []).append(result)
        if external_id not in links or links[external_id].community is None:
            links[external_id] = link.thread

    lock_threads(session)
    saved = saved_threads(session, platform, links)
    new, known = [], []
    for external_id, identity in links.items():
        thread = saved.get(external_id)
        if thread is None:
            thread = new_thread(identity, checked_at)
            session.add(thread)
            new.append(thread)
        else:
            known.append(thread)
        thread.community = thread.community or identity.community
        update_thread(thread, copies[external_id], checked_at)
        if feed is SearchFeed.RANKING:
            thread.in_ranking = True
        else:
            thread.in_fresh = True
    session.flush()

    threads = new + known
    save_findings(
        session,
        {thread.id: copies[thread.external_id][0].position for thread in threads},
        query=query,
        feed=feed,
        checked_at=checked_at,
    )
    if feed is SearchFeed.RANKING:
        refresh_google_positions(session, threads)
    return SavedResults(new=new, known=known, ignored=ignored)


def add_by_link(
    session: Session, url: str, *, now: datetime, platform: Platform = Platform.REDDIT
) -> tuple[Thread, bool]:
    """The thread behind a link, and whether it is new. A known one keeps its status."""
    link = get_adapter(platform).parse_thread_link(url)
    if isinstance(link, LinkProblem):
        raise ApiError(422, link.reason.value, link.message)
    lock_threads(session)
    thread = saved_threads(session, platform, [link.thread.external_id]).get(
        link.thread.external_id
    )
    is_new = thread is None
    if thread is None:
        thread = new_thread(link.thread, now)
        session.add(thread)
    thread.community = thread.community or link.thread.community
    thread.added_by_link = True
    session.flush()
    return thread, is_new


def find_thread(session: Session, thread_id: uuid.UUID) -> Thread:
    thread = session.get(Thread, thread_id)
    if thread is None:
        raise ApiError(404, "not_found", "This thread was not found.")
    return thread


def lock_thread(session: Session, thread_id: uuid.UUID) -> Thread:
    """Adding text and dismissing take turns, so a dismissed thread never keeps text."""
    thread = session.scalar(
        select(Thread)
        .where(Thread.id == thread_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if thread is None:
        raise ApiError(404, "not_found", "This thread was not found.")
    return thread


def refresh_google_positions(session: Session, threads: Sequence[Thread]) -> None:
    """Copy each thread's best current place from its findings. Call after changing those."""
    findings: dict[uuid.UUID, list[ThreadFinding]] = {thread.id: [] for thread in threads}
    for finding in session.scalars(
        select(ThreadFinding).where(
            ThreadFinding.thread_id.in_(findings), ThreadFinding.feed == SearchFeed.RANKING
        )
    ):
        findings[finding.thread_id].append(finding)
    for thread in threads:
        checks = findings[thread.id]
        if not checks:
            continue
        newest = max(check.last_checked_at for check in checks)
        current = [check for check in checks if newest - check.last_checked_at < POSITION_LIFETIME]
        places = [(check.position, check) for check in current if check.position is not None]
        if places:
            best = min(place for place, _ in places)
            thread.google_position = best
            thread.google_position_checked_at = max(
                check.last_checked_at for place, check in places if place == best
            )
        else:
            thread.google_position = None
            thread.google_position_checked_at = newest
    session.flush()


def previous_positions(
    session: Session, thread_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, int | None]:
    """Each thread's best place at the check before the latest one of every search.

    Leaves out threads that no search has checked twice. Ignores the same outdated searches as
    `refresh_google_positions`, so the two can be compared.
    """
    checks = (
        select(
            ThreadFinding.thread_id,
            ThreadPositionCheck.position,
            ThreadFinding.last_checked_at,
            func.max(ThreadFinding.last_checked_at)
            .over(partition_by=ThreadFinding.thread_id)
            .label("newest"),
            func.row_number()
            .over(
                partition_by=ThreadPositionCheck.finding_id,
                order_by=ThreadPositionCheck.checked_at.desc(),
            )
            .label("age"),
        )
        .join(ThreadPositionCheck, ThreadPositionCheck.finding_id == ThreadFinding.id)
        .where(ThreadFinding.thread_id.in_(list(thread_ids)))
        .subquery()
    )
    rows = session.execute(
        select(checks.c.thread_id, func.min(checks.c.position))
        .where(checks.c.age == 2, checks.c.newest - checks.c.last_checked_at < POSITION_LIFETIME)
        .group_by(checks.c.thread_id)
    )
    return {thread_id: position for thread_id, position in rows}


def assign_thread(
    session: Session, thread_id: uuid.UUID, user_id: uuid.UUID | None
) -> tuple[Thread, bool]:
    """Give a thread to a member who can open it, or to nobody. Does not commit.

    Returns the thread, and whether this changed who has it.
    """
    if user_id is not None:
        # Locked before the thread, in the same order as when a member is removed.
        member = session.scalar(
            select(OrganizationMember)
            .where(OrganizationMember.user_id == user_id)
            .with_for_update(read=True, key_share=True)
            .execution_options(populate_existing=True)
        )
        if member is None:
            raise ApiError(422, "not_a_member", "This person is not in your organization.")
        if Permission.VIEW_WORK not in permissions_for(Role(role) for role in member.roles):
            raise ApiError(
                422, "cannot_open_threads", "This person's role does not let them open threads."
            )
    # Two equal requests at once take turns, so only one of them is a change.
    thread = lock_thread(session, thread_id)
    changed = thread.assigned_to != user_id
    thread.assigned_to = user_id
    session.flush()
    session.refresh(thread, ["assignee"])
    return thread, changed


def lock_threads(session: Session) -> None:
    """Let one save at a time add threads to an organization, until it commits."""
    key = f"threads:{session.info[ORGANIZATION]}"
    session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))


def saved_threads(
    session: Session, platform: Platform, external_ids: Iterable[str]
) -> dict[str, Thread]:
    rows = session.scalars(
        select(Thread)
        .where(Thread.platform == platform, Thread.external_id.in_(list(external_ids)))
        .execution_options(populate_existing=True)
    )
    return {thread.external_id: thread for thread in rows}


def new_thread(identity: ThreadIdentity, seen_at: datetime) -> Thread:
    return Thread(
        platform=identity.platform,
        external_id=identity.external_id,
        url=identity.canonical_url,
        status=ThreadStatus.NEW,
        first_seen_at=seen_at,
        last_seen_at=seen_at,
    )


def update_thread(thread: Thread, copies: list[SearchResult], checked_at: datetime) -> None:
    """Bring a thread up to date with its results in one search, best place first."""
    title = first_text((copy.title for copy in copies), MAX_TITLE_LENGTH, thread.platform)
    snippet = first_text((copy.snippet for copy in copies), MAX_SNIPPET_LENGTH, thread.platform)
    if checked_at >= thread.last_seen_at:
        thread.title = better_text(thread.title, title)
        thread.snippet = better_text(thread.snippet, snippet)
    else:
        thread.title = thread.title or title
        thread.snippet = thread.snippet or snippet

    # Search engines sometimes show the date of the last comment, so the earliest is best.
    dates = [copy.published_at for copy in copies if copy.published_at is not None]
    dates = [date for date in dates if date - checked_at <= MAX_DATE_AHEAD]
    if thread.posted_at is not None:
        dates.append(thread.posted_at)
    thread.posted_at = min(dates, default=None)

    thread.first_seen_at = min(thread.first_seen_at, checked_at)
    thread.last_seen_at = max(thread.last_seen_at, checked_at)


def first_text(texts: Iterable[str], max_length: int, platform: str) -> str | None:
    cleaned = (clean(text, max_length, platform) for text in texts)
    return next((text for text in cleaned if text), None)


def save_findings(
    session: Session,
    positions: dict[uuid.UUID, int],
    *,
    query: str,
    feed: SearchFeed,
    checked_at: datetime,
) -> None:
    key = make_key(query)
    rows = session.scalars(
        select(ThreadFinding)
        .where(
            ThreadFinding.thread_id.in_(positions),
            ThreadFinding.feed == feed,
            ThreadFinding.query_key == key,
        )
        .execution_options(populate_existing=True)
    )
    saved = {finding.thread_id: finding for finding in rows}
    for thread_id, position in positions.items():
        finding = saved.get(thread_id)
        if finding is None:
            session.add(
                ThreadFinding(
                    thread_id=thread_id,
                    feed=feed,
                    query=query,
                    query_key=key,
                    position=position,
                    first_seen_at=checked_at,
                    last_checked_at=checked_at,
                )
            )
            continue
        finding.first_seen_at = min(finding.first_seen_at, checked_at)
        if checked_at >= finding.last_checked_at:
            finding.query = query
            finding.position = position
            finding.last_checked_at = checked_at
    session.flush()
