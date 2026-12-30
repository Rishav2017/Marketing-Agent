"""Counts what happened in a period, with one grouped query for each kind of record."""

import enum
import uuid
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from sqlalchemy import Select, and_, func, or_, select, true
from sqlalchemy.orm import Session

from reach_copilot.analytics.period import Period
from reach_copilot.models import Poster
from reach_copilot.profile.models import SearchQuery
from reach_copilot.replies.approval_models import ReplyApproval, RequestStatus
from reach_copilot.replies.models import ReplyProject
from reach_copilot.replies.published_models import PublishedReply, PublishedStatus
from reach_copilot.results.models import Label, Metric
from reach_copilot.results.totals import GroupBy, searches_of, sum_results
from reach_copilot.scoring.assessment import INTENT_LEVELS, IntentLevel
from reach_copilot.threads.models import Thread, ThreadFinding


class Split(enum.StrEnum):
    NONE = "none"
    TIME = "time"
    COMMUNITY = "community"
    # Each search that found the thread, as in `results/totals.py`. These groups overlap.
    KEYWORD = "keyword"
    PUBLISHER = "publisher"


# A community's name, a search's key, a poster's ID or the first day of a part of the period.
# None: the community is unknown, no search found the thread, or nobody was chosen to post.
Key = str | uuid.UUID | date | None

RESULT_GROUPS = {
    Split.NONE: GroupBy.COMMUNITY,
    Split.TIME: GroupBy.DAY,
    Split.COMMUNITY: GroupBy.COMMUNITY,
    Split.KEYWORD: GroupBy.KEYWORD,
    Split.PUBLISHER: GroupBy.PUBLISHER,
}
HIGH_INTENT = [kind for kind, level in INTENT_LEVELS.items() if level is IntentLevel.HIGH]
STILL_THERE = (PublishedStatus.LIVE, PublishedStatus.LOCKED)


@dataclass
class Counts:
    """`figures.py` says what each figure makes of these."""

    # Threads first seen in the period, the opportunities among them, those whose writer
    # seems to want a product, and those with a reply.
    found: int = 0
    opportunities: int = 0
    high_intent: int = 0
    answered: int = 0
    # Requests decided in the period, those approved, and the approved ones published since.
    decided: int = 0
    approved: int = 0
    approved_and_published: int = 0
    # Replies published in the period, and what people said about them since.
    published: int = 0
    never_checked: int = 0
    status_known: int = 0
    still_there: int = 0
    with_upvotes: int = 0
    upvotes: int = 0
    # Visits and leads of the period that are credited to a reply.
    results: Counter[tuple[Metric, Label]] = field(default_factory=Counter)


def count(session: Session, period: Period, split: Split = Split.NONE) -> dict[Key, Counts]:
    """Only groups in which something happened. Without a split, one group with the key None."""
    groups: dict[Key, Counts] = defaultdict(Counts)
    queries = [requests_query(period, split), published_query(period, split)]
    if split is not Split.PUBLISHER:
        queries.append(threads_query(period, split))
    for query in queries:
        for row in session.execute(query):
            values = dict(row._mapping)
            group = groups[values.pop("split_key", None)]
            for name, value in values.items():
                setattr(group, name, value or 0)
    for result in sum_results(session, RESULT_GROUPS[split], period.first_day, period.last_day):
        key: Key = None if split is Split.NONE else result.key
        if split is Split.TIME and isinstance(result.key, date):
            key = period.start_of_part(result.key)
        groups[key].results[result.metric, result.label] += result.amount
    return groups


def threads_query(period: Period, split: Split) -> Select[Any]:
    worth_it = Thread.is_opportunity.is_(True)
    query = (
        select(
            func.count(Thread.id).label("found"),
            func.count(Thread.id).filter(worth_it).label("opportunities"),
            func.count(Thread.id)
            .filter(worth_it, Thread.intent_type.in_(HIGH_INTENT))
            .label("high_intent"),
            # A thread has at most one published reply, so the join repeats nothing.
            func.count(PublishedReply.id).filter(worth_it).label("answered"),
        )
        .outerjoin(PublishedReply, PublishedReply.thread_id == Thread.id)
        .where(Thread.first_seen_at >= period.start, Thread.first_seen_at < period.end)
    )
    return divided(
        query,
        period,
        split,
        at=Thread.first_seen_at,
        community=Thread.community,
        thread=Thread.id,
        every_thread=True,
    )


def requests_query(period: Period, split: Split) -> Select[Any]:
    # An approval counts on its day, also if it was sent back or ended by an edit later.
    decided_at = func.coalesce(ReplyApproval.approved_at, ReplyApproval.closed_at)
    query = (
        select(
            func.count(ReplyApproval.id).label("decided"),
            func.count(ReplyApproval.approved_at).label("approved"),
            func.count(ReplyApproval.published_at).label("approved_and_published"),
        )
        .join(ReplyProject, ReplyProject.id == ReplyApproval.project_id)
        .join(Thread, Thread.id == ReplyProject.thread_id)
        .where(
            or_(
                in_period(ReplyApproval.approved_at, period),
                and_(
                    ReplyApproval.approved_at.is_(None),
                    ReplyApproval.status == RequestStatus.SENT_BACK,
                    in_period(ReplyApproval.closed_at, period),
                ),
            )
        )
    )
    return divided(
        query,
        period,
        split,
        at=decided_at,
        community=Thread.community,
        thread=Thread.id,
        # Only an approval copies who will post. Otherwise it is whoever is chosen now.
        poster=func.coalesce(ReplyApproval.poster_id, ReplyProject.poster_id),
    )


def published_query(period: Period, split: Split) -> Select[Any]:
    replies = func.count(PublishedReply.id)
    query = select(
        replies.label("published"),
        replies.filter(PublishedReply.status_checked_at.is_(None)).label("never_checked"),
        replies.filter(PublishedReply.status != PublishedStatus.UNKNOWN).label("status_known"),
        replies.filter(PublishedReply.status.in_(STILL_THERE)).label("still_there"),
        func.count(PublishedReply.upvotes).label("with_upvotes"),
        func.sum(PublishedReply.upvotes).label("upvotes"),
    ).where(in_period(PublishedReply.published_at, period))
    return divided(
        query,
        period,
        split,
        at=PublishedReply.published_at,
        community=PublishedReply.community,
        thread=PublishedReply.thread_id,
        poster=PublishedReply.poster_id,
    )


def in_period(moment: Any, period: Period) -> Any:
    return and_(moment >= period.start, moment < period.end)


def divided(
    query: Select[Any],
    period: Period,
    split: Split,
    *,
    at: Any,
    community: Any,
    thread: Any,
    poster: Any = None,
    every_thread: bool = False,
) -> Select[Any]:
    """The query with a `split_key` for each group. By keyword, a row counts in several.

    `every_thread` is for a query over threads, not replies: reading all findings once is then
    faster than looking them up for each row.
    """
    if split is Split.NONE:
        return query
    key: Any
    if split is Split.TIME:
        key = func.date(func.date_trunc(period.unit.value, func.timezone("UTC", at)))
    elif split is Split.KEYWORD:
        if every_thread:
            found_by = (
                select(ThreadFinding.thread_id, ThreadFinding.query_key).distinct().subquery()
            )
            query = query.outerjoin(found_by, found_by.c.thread_id == thread)
            key = found_by.c.query_key
        else:
            searches = searches_of(thread)
            query = query.outerjoin(searches, true())
            key = searches.c.query_key
    else:
        key = community if split is Split.COMMUNITY else poster
    # By its name, because Postgres does not see that two expressions with parameters are equal.
    return query.add_columns(key.label("split_key")).group_by("split_key")


def first_found_on(session: Session) -> date | None:
    """The day (UTC) of the first thread. Before it, 0 threads would be a made-up number."""
    return session.scalar(select(func.date(func.timezone("UTC", func.min(Thread.first_seen_at)))))


def group_names(session: Session, split: Split, keys: Iterable[Key]) -> dict[Key, str]:
    """What people call the groups. A community is its own name."""
    rows: Any = []
    if split is Split.KEYWORD:
        rows = session.execute(select(SearchQuery.key, SearchQuery.text)).all()
        removed = {key for key in keys if key is not None} - {key for key, _ in rows}
        if removed:  # There are far more findings than searches.
            rows += session.execute(
                select(ThreadFinding.query_key, func.min(ThreadFinding.query))
                .where(ThreadFinding.query_key.in_(removed))
                .group_by(ThreadFinding.query_key)
            ).all()
    elif split is Split.PUBLISHER:
        rows = session.execute(select(Poster.id, Poster.name))
    return {key: name for key, name in rows}
