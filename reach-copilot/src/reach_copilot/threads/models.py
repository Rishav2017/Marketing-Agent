"""Tables for discovered threads.

Later tables can point at a thread or a finding through (organization_id, id).
"""

import enum
import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import (
    CheckConstraint,
    Computed,
    DateTime,
    ForeignKeyConstraint,
    Index,
    String,
    Text,
    UniqueConstraint,
    false,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned

if TYPE_CHECKING:
    from reach_copilot.models import Person
    from reach_copilot.scoring.models import ThreadScore


class ThreadStatus(enum.StrEnum):
    """What people decided about a thread. How far its reply is belongs to the draft."""

    NEW = "new"
    SAVED = "saved"
    DISMISSED = "dismissed"


class SearchFeed(enum.StrEnum):
    # An ordinary search. Only this one says where a thread ranks on Google.
    RANKING = "ranking"
    # A search limited to the past day or week.
    FRESH = "fresh"


class Feed(enum.StrEnum):
    """Every way a thread can arrive."""

    RANKING = "ranking"
    FRESH = "fresh"
    ADDED = "added"


def one_of(column: str, values: type[enum.StrEnum]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


# The line break keeps a search from matching across the two.
SEARCH_TEXT_SQL = "lower(coalesce(title, '') || chr(10) || coalesce(snippet, ''))"


class Thread(OrganizationOwned, Timestamps, Base):
    """One thread. We never store who wrote it or commented on it."""

    __tablename__ = "discovered_threads"
    __table_args__ = (
        UniqueConstraint("organization_id", "platform", "external_id"),
        UniqueConstraint("organization_id", "id"),
        # Someone who leaves the organization keeps no work in it.
        ForeignKeyConstraint(
            ["organization_id", "assigned_to"],
            ["organization_members.organization_id", "organization_members.user_id"],
            ondelete="SET NULL (assigned_to)",
        ),
        CheckConstraint(one_of("status", ThreadStatus), name="valid_status"),
        # One for each way to sort the list, and one for the community filter.
        Index("ix_discovered_threads_found", "organization_id", "first_seen_at", "id"),
        Index(
            "ix_discovered_threads_posted",
            "organization_id",
            text("posted_at DESC NULLS LAST"),
            "id",
        ),
        Index("ix_discovered_threads_position", "organization_id", "google_position", "id"),
        Index(
            "ix_discovered_threads_score",
            "organization_id",
            text("score_total DESC NULLS LAST"),
            "id",
        ),
        Index("ix_discovered_threads_community", "organization_id", "community"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    platform: Mapped[str] = mapped_column(String(20))
    external_id: Mapped[str] = mapped_column(String(100))
    url: Mapped[str] = mapped_column(Text)
    # Empty while no link has named it.
    community: Mapped[str | None] = mapped_column(String(100))
    # Both come from search results, so a thread added by link starts without them.
    title: Mapped[str | None] = mapped_column(Text)
    snippet: Mapped[str | None] = mapped_column(Text)
    # Prepared by Postgres, because lowering every row during a search is slow.
    search_text: Mapped[str] = mapped_column(Text, Computed(SEARCH_TEXT_SQL), deferred=True)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(
        String(20), default=ThreadStatus.NEW, server_default=ThreadStatus.NEW.value
    )
    # The user who takes care of it.
    assigned_to: Mapped[uuid.UUID | None]

    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Copied from the findings so the list can filter and sort quickly.
    in_ranking: Mapped[bool] = mapped_column(default=False, server_default=false())
    in_fresh: Mapped[bool] = mapped_column(default=False, server_default=false())
    added_by_link: Mapped[bool] = mapped_column(default=False, server_default=false())
    google_position: Mapped[int | None]
    google_position_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The latest time it was on Google's first page for a search whose check before had not
    # found it there. Empty if it was there from the start.
    entered_top_ten_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    entered_top_ten_query: Mapped[str | None] = mapped_column(Text)

    # Copied from the score by scoring/service.py for the same reason. Empty without a score.
    score_total: Mapped[int | None]
    is_opportunity: Mapped[bool | None]
    intent_type: Mapped[str | None] = mapped_column(String(50))
    # Unusable AI answers so far, and until when a worker has this thread to itself.
    scoring_failures: Mapped[int] = mapped_column(default=0, server_default="0")
    scoring_claimed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    score: Mapped["ThreadScore | None"] = relationship(viewonly=True)
    assignee: Mapped["Person | None"] = relationship(
        viewonly=True, primaryjoin="foreign(Thread.assigned_to) == Person.id"
    )

    @property
    def feeds(self) -> list[Feed]:
        return [feed for feed, column in FEED_COLUMNS.items() if getattr(self, column.key)]


FEED_COLUMNS = {
    Feed.RANKING: Thread.in_ranking,
    Feed.FRESH: Thread.in_fresh,
    Feed.ADDED: Thread.added_by_link,
}


class ThreadFinding(OrganizationOwned, Timestamps, Base):
    """One search that found a thread, with its latest place in those results.

    Keeps the query's text instead of pointing at its row. The history then outlives a removed
    query, and continues if the same query is added again.
    """

    __tablename__ = "thread_findings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "thread_id"],
            ["discovered_threads.organization_id", "discovered_threads.id"],
            ondelete="CASCADE",
        ),
        # In this order, so that each thread's searches can be read from the index without repeats.
        UniqueConstraint("organization_id", "thread_id", "query_key", "feed"),
        UniqueConstraint("organization_id", "id"),
        CheckConstraint(one_of("feed", SearchFeed), name="valid_feed"),
        CheckConstraint("position >= 1", name="valid_position"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    thread_id: Mapped[uuid.UUID]
    feed: Mapped[str] = mapped_column(String(20))
    query: Mapped[str] = mapped_column(Text)
    query_key: Mapped[str] = mapped_column(Text)  # as in search_queries.key
    # Empty when the last check no longer found the thread.
    position: Mapped[int | None]
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ThreadPositionCheck(OrganizationOwned, Timestamps, Base):
    """The place of a ranking finding at one check. Only searches that ran are recorded."""

    __tablename__ = "thread_position_checks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "finding_id"],
            ["thread_findings.organization_id", "thread_findings.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("organization_id", "finding_id", "checked_at"),
        CheckConstraint("position >= 1", name="valid_position"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    finding_id: Mapped[uuid.UUID]
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Empty when it was not on the first page.
    position: Mapped[int | None]


class ThreadContent(OrganizationOwned, Timestamps, Base):
    """The post and comments a person pasted, without names. See text_intake.py."""

    __tablename__ = "thread_content"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "thread_id"],
            ["discovered_threads.organization_id", "discovered_threads.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("organization_id", "thread_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    thread_id: Mapped[uuid.UUID]
    post: Mapped[str] = mapped_column(Text)
    comments: Mapped[str | None] = mapped_column(Text)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    delete_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
