"""The searches of an organization.

Ranking and fresh scans run the same ones. The ranking scan adds what it takes to keep checking the
threads we replied in. The fresh scan adds one weekly search inside each subreddit. A place in
those results is no Google ranking, so the ranking scan leaves them out.
"""

import uuid
from collections.abc import Collection, Iterable

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import Platform
from reach_copilot.profile.models import (
    Competitor,
    Keyword,
    RemovedSearchQuery,
    SearchQuery,
    Subreddit,
)
from reach_copilot.profile.text import make_key
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.threads.models import SearchFeed, ThreadFinding


def list_searches(
    queries: Iterable[str],
    keywords: Iterable[str],
    competitors: Iterable[str],
    switched_off: Collection[str] = (),
) -> list[str]:
    """The saved queries, then those built from keywords and competitors, without repeats.

    Give only active items. `switched_off` holds the keys of queries a person paused or removed,
    so that building them again does not bring them back.
    """
    searches = {make_key(query): query for query in queries}
    for query in get_adapter(Platform.REDDIT).search_queries(keywords, competitors):
        key = make_key(query)
        if key not in switched_off:
            searches.setdefault(key, query)
    return list(searches.values())


def organization_searches(session: Session) -> list[str]:
    """What this session's organization searches for now. Empty if there is nothing yet."""
    saved = session.scalars(select(SearchQuery).order_by(SearchQuery.key)).all()
    paused = {query.key for query in saved if not query.active}
    return list_searches(
        [query.text for query in saved if query.active],
        session.scalars(select(Keyword.text).where(Keyword.active).order_by(Keyword.key)),
        session.scalars(select(Competitor.text).where(Competitor.active).order_by(Competitor.key)),
        paused | set(session.scalars(select(RemovedSearchQuery.key))),
    )


def subreddit_searches(session: Session) -> dict[str, str]:
    """One search for each active subreddit, for the oldest active keywords.

    The oldest, so that adding one more keyword does not turn all of these into new searches.
    """
    return get_adapter(Platform.REDDIT).community_queries(
        session.scalars(select(Subreddit.text).where(Subreddit.active).order_by(Subreddit.key)),
        session.scalars(
            select(Keyword.text).where(Keyword.active).order_by(Keyword.created_at, Keyword.key)
        ),
    )


def has_fresh_searches(session: Session) -> bool:
    return bool(organization_searches(session) or subreddit_searches(session))


def ranking_searches(session: Session) -> list[str]:
    """`organization_searches`, and one more for each thread that those would no longer check.

    That happens to a thread with a published reply when the searches that found it are paused or
    removed. Its best one then goes on, so that its position is still checked weekly. A search
    inside one subreddit cannot tell a position, so it never goes on.
    """
    is_community_query = get_adapter(Platform.REDDIT).is_community_query
    searches = {make_key(query): query for query in organization_searches(session)}
    findings: dict[uuid.UUID, list[ThreadFinding]] = {}
    for finding in session.scalars(
        select(ThreadFinding)
        .where(ThreadFinding.thread_id.in_(threads_with_a_reply()))
        .order_by(
            ThreadFinding.feed != SearchFeed.RANKING,
            ThreadFinding.position.nulls_last(),
            ThreadFinding.last_checked_at.desc(),
            ThreadFinding.id,
        )
    ):
        if not is_community_query(finding.query):
            findings.setdefault(finding.thread_id, []).append(finding)
    for found_by in findings.values():
        if not any(finding.query_key in searches for finding in found_by):
            searches[found_by[0].query_key] = found_by[0].query
    return list(searches.values())


def threads_with_a_reply() -> Select[tuple[uuid.UUID | None]]:
    return select(PublishedReply.thread_id).where(PublishedReply.thread_id.is_not(None))
