"""Adding up visits and leads, for analytics.

Sums keep each label apart. Do not add labels together: the same visit can be in a measured and in
an estimated number.
"""

import enum
import uuid
from collections import Counter
from collections.abc import Sequence
from datetime import date
from typing import Any, NamedTuple

from sqlalchemy import ColumnElement, FromClause, Row, func, select, true
from sqlalchemy.orm import Session

from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.models import Evidence, Label, Metric, ReplyResult, allowed_evidence
from reach_copilot.threads.models import ThreadFinding


class GroupBy(enum.StrEnum):
    REPLY = "reply"  # PublishedReply.id
    COMMUNITY = "community"  # PublishedReply.community, on Reddit the subreddit
    # ThreadFinding.query_key: each search that found the thread. One reply counts under each of
    # its searches, so these sums overlap and do not add up to a total.
    KEYWORD = "keyword"
    PUBLISHER = "publisher"  # PublishedReply.poster_id
    DAY = "day"  # ReplyResult.happened_on


class ResultSum(NamedTuple):
    # None if the community is not known, or if no search found the thread.
    key: uuid.UUID | str | date | None
    metric: Metric
    label: Label
    amount: int


class Total(NamedTuple):
    metric: Metric
    label: Label
    amount: int


def sum_results(
    session: Session, by: GroupBy, first_day: date | None = None, last_day: date | None = None
) -> list[ResultSum]:
    """The visits and leads credited to replies, from the first to the last day, both included.

    Leads without a known reply are never in here: see `uncredited_leads`.
    """
    key: Any = {
        GroupBy.REPLY: PublishedReply.id,
        GroupBy.COMMUNITY: PublishedReply.community,
        GroupBy.PUBLISHER: PublishedReply.poster_id,
        GroupBy.DAY: ReplyResult.happened_on,
    }.get(by)
    searches = searches_of(PublishedReply.thread_id)
    if by is GroupBy.KEYWORD:
        key = searches.c.query_key
    amount = func.sum(ReplyResult.amount)
    query = select(key, ReplyResult.metric, ReplyResult.evidence, amount).join(
        PublishedReply, PublishedReply.id == ReplyResult.published_reply_id
    )
    if by is GroupBy.KEYWORD:
        query = query.outerjoin(searches, true())
    rows = session.execute(
        query.where(*between(first_day, last_day)).group_by(
            key, ReplyResult.metric, ReplyResult.evidence
        )
    ).all()
    sums: Counter[tuple[uuid.UUID | str | date | None, Metric, Label]] = Counter()
    for group, metric, evidence, total in rows:
        label = allowed_evidence(Metric(metric), credited=True)[Evidence(evidence)]
        sums[group, Metric(metric), label] += total
    return [ResultSum(*group, total) for group, total in sums.items()]


def searches_of(thread_id: Any) -> FromClause:
    """The searches that found the thread of each row, once each. Join it on `true()`.

    It looks up every thread by itself. That is best for thousands of replies, not for all threads.
    """
    return (
        select(ThreadFinding.query_key)
        .where(ThreadFinding.thread_id == thread_id)
        .distinct()
        .lateral()
    )


def uncredited_leads(
    session: Session, first_day: date | None = None, last_day: date | None = None
) -> list[Total]:
    return totals_of(session, None, first_day, last_day)


def totals_of(
    session: Session,
    published_reply_id: uuid.UUID | None,
    first_day: date | None = None,
    last_day: date | None = None,
) -> list[Total]:
    """The numbers of one reply, or of the leads without one."""
    rows: Sequence[Row[tuple[str, str, int]]] = session.execute(
        select(ReplyResult.metric, ReplyResult.evidence, func.sum(ReplyResult.amount))
        .where(
            ReplyResult.published_reply_id.is_not_distinct_from(published_reply_id),
            *between(first_day, last_day),
        )
        .group_by(ReplyResult.metric, ReplyResult.evidence)
    ).all()
    credited = published_reply_id is not None
    sums: Counter[tuple[Metric, Label]] = Counter()
    for metric, evidence, total in rows:
        label = allowed_evidence(Metric(metric), credited=credited)[Evidence(evidence)]
        sums[Metric(metric), label] += total
    # Visits before leads, and what is surest first.
    order = list(Metric), list(Label)
    return [
        Total(*group, total)
        for group, total in sorted(
            sums.items(), key=lambda item: (order[0].index(item[0][0]), order[1].index(item[0][1]))
        )
    ]


def between(first_day: date | None, last_day: date | None) -> list[ColumnElement[bool]]:
    conditions = []
    if first_day is not None:
        conditions.append(ReplyResult.happened_on >= first_day)
    if last_day is not None:
        conditions.append(ReplyResult.happened_on <= last_day)
    return conditions
