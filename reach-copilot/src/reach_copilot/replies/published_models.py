"""The table of published replies.

A record holds its own copy of what was posted, because the approval, the drafts and the
thread's text may go. A trigger refuses to change that copy. Later tables can point at a record
through (organization_id, id).
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.schema import UniqueConstraint

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.platforms.base import PublishedStatus as PublishedStatus
from reach_copilot.replies.models import one_of
from reach_copilot.tenancy import OrganizationOwned


def may_outlive(column: str, table: str) -> ForeignKeyConstraint:
    """Only the link is emptied when the other row goes."""
    return ForeignKeyConstraint(
        ["organization_id", column],
        [f"{table}.organization_id", f"{table}.id"],
        ondelete=f"SET NULL ({column})",
    )


class PublishedReply(OrganizationOwned, Timestamps, Base):
    """One reply that its publisher says they posted, and where."""

    __tablename__ = "published_replies"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        # One reply for each thread, also after our own row for the thread is gone.
        UniqueConstraint("organization_id", "platform", "thread_external_id"),
        may_outlive("approval_id", "reply_approvals"),
        may_outlive("thread_id", "discovered_threads"),
        ForeignKeyConstraint(
            ["organization_id", "poster_id"], ["posters.organization_id", "posters.id"]
        ),
        CheckConstraint(one_of("status", PublishedStatus), name="valid_status"),
        CheckConstraint(
            "status = 'unknown' OR status_checked_at IS NOT NULL", name="known_since_a_check"
        ),
        CheckConstraint("(upvotes IS NULL) = (upvotes_checked_at IS NULL)", name="dated_upvotes"),
        CheckConstraint(
            "(example_since IS NULL) = (example_by_user_id IS NULL)",
            name="example_chosen_by_a_person",
        ),
        Index("ix_published_replies_list", "organization_id", "published_at", "id"),
        Index("ix_published_replies_poster", "organization_id", "poster_id", "published_at"),
        Index("ix_published_replies_approval", "organization_id", "approval_id"),
        Index("ix_published_replies_thread", "organization_id", "thread_id"),
        Index(
            "ix_published_replies_examples",
            "organization_id",
            postgresql_where=text("example_since IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    approval_id: Mapped[uuid.UUID | None]

    # The thread.
    thread_id: Mapped[uuid.UUID | None]
    platform: Mapped[str] = mapped_column(String(20))
    thread_external_id: Mapped[str] = mapped_column(String(100))
    thread_url: Mapped[str] = mapped_column(Text)
    thread_title: Mapped[str | None] = mapped_column(Text)
    community: Mapped[str | None] = mapped_column(String(100))

    # The reply, as it was approved. Empty only if the thread's text, which it repeated, was deleted
    # between posting the reply and recording it here.
    text: Mapped[str | None] = mapped_column(Text)
    fingerprint: Mapped[str] = mapped_column(String(64))
    # Of the verification it was approved with.
    outcome: Mapped[str] = mapped_column(String(20))
    disclosure: Mapped[str] = mapped_column(Text)
    mentions_product: Mapped[bool]

    # Who posted it, with the name and account of that day.
    poster_id: Mapped[uuid.UUID]
    poster_name: Mapped[str] = mapped_column(String(200))
    reddit_username: Mapped[str] = mapped_column(String(20))
    # Not a foreign key, because deleting an account may not change this record.
    published_by_user_id: Mapped[uuid.UUID]
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    # Where it is, as the publisher told us. Not frozen, so that a wrong link can be corrected.
    comment_id: Mapped[str] = mapped_column(String(100))
    url: Mapped[str] = mapped_column(Text)

    # Copied from the newest check by status_checks.py, so the list can filter and sort.
    status: Mapped[str] = mapped_column(
        String(20), default=PublishedStatus.UNKNOWN, server_default=PublishedStatus.UNKNOWN.value
    )
    status_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # From the newest check that gave a number, which can be an older one.
    upvotes: Mapped[int | None]
    upvotes_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Set when a person chose it as an example of style: see style_examples.py.
    example_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Not a foreign key, because deleting an account may not change this record.
    example_by_user_id: Mapped[uuid.UUID | None]


class PublishedReplyCheck(OrganizationOwned, Timestamps, Base):
    """What a person saw one time they looked at a published reply. Never changed afterwards."""

    __tablename__ = "published_reply_checks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "published_reply_id"],
            ["published_replies.organization_id", "published_replies.id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(one_of("status", PublishedStatus), name="valid_status"),
        Index(
            "ix_published_reply_checks_newest",
            "organization_id",
            "published_reply_id",
            "checked_at",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    published_reply_id: Mapped[uuid.UUID]
    status: Mapped[str] = mapped_column(String(20))
    # Empty when the person gave none, for example because the reply is gone.
    upvotes: Mapped[int | None]
    # When they looked, which can be before they told us.
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Not a foreign key, because deleting an account may not change this record.
    checked_by_user_id: Mapped[uuid.UUID]
