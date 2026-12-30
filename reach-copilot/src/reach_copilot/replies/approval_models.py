"""Tables for approving replies. `approvals.py` decides how a request may move."""

import enum
import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKeyConstraint, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.schema import UniqueConstraint

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.replies.models import belongs_to, one_of
from reach_copilot.tenancy import OrganizationOwned


class RequestStatus(enum.StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    PUBLISHED = "published"
    TRACKED = "tracked"
    # Both are over. The draft can be submitted again as a new request.
    SENT_BACK = "sent_back"
    ENDED = "ended"


# At most one of these for each thread, so a thread never gets two replies.
CURRENT = (
    RequestStatus.PENDING,
    RequestStatus.APPROVED,
    RequestStatus.PUBLISHED,
    RequestStatus.TRACKED,
)
CURRENT_SQL = "status IN ({})".format(", ".join(f"'{status}'" for status in CURRENT))


class EndReason(enum.StrEnum):
    EDITED = "edited"
    POSTER_CHANGED = "poster_changed"
    THREAD_DISMISSED = "thread_dismissed"


class ReplyApproval(OrganizationOwned, Timestamps, Base):
    """One version of a draft, submitted for approval, and what became of it.

    Approving copies everything that was approved into the row, because deleting the thread's
    text empties revisions. A trigger refuses to change that copy. Only its text can go: until it is
    published, a text that repeats the thread is emptied together with the thread's text.
    """

    __tablename__ = "reply_approvals"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        belongs_to("project_id", "reply_projects"),
        belongs_to("draft_id", "reply_drafts"),
        belongs_to("revision_id", "reply_revisions"),
        ForeignKeyConstraint(
            ["organization_id", "poster_id"], ["posters.organization_id", "posters.id"]
        ),
        CheckConstraint(one_of("status", RequestStatus), name="valid_status"),
        CheckConstraint(
            "num_nulls(approved_at, approved_by_user_id, fingerprint, outcome, poster_id,"
            " poster_name, reddit_username, disclosure, mentions_product) IN (0, 9)"
            " AND (text IS NULL OR approved_at IS NOT NULL)",
            name="approved_as_a_whole",
        ),
        CheckConstraint(
            "CASE WHEN status = 'pending' THEN approved_at IS NULL"
            " WHEN status IN ('approved', 'published', 'tracked') THEN approved_at IS NOT NULL"
            " ELSE true END",
            name="approved_when_status_says_so",
        ),
        CheckConstraint(
            "(status IN ('published', 'tracked')) = (published_at IS NOT NULL)"
            " AND (published_at IS NULL OR opened_at IS NOT NULL)",
            name="published_when_status_says_so",
        ),
        CheckConstraint(
            "(status = 'sent_back') = (comment IS NOT NULL)"
            " AND (status = 'ended') = (end_reason IS NOT NULL)"
            " AND (status IN ('sent_back', 'ended')) = (closed_at IS NOT NULL)",
            name="closed_with_a_reason",
        ),
        Index(
            "uq_reply_approvals_current",
            "organization_id",
            "project_id",
            unique=True,
            postgresql_where=text(CURRENT_SQL),
        ),
        Index("ix_reply_approvals_list", "organization_id", "status", "created_at", "id"),
        Index("ix_reply_approvals_poster", "organization_id", "poster_id", "published_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID]
    draft_id: Mapped[uuid.UUID]
    revision_id: Mapped[uuid.UUID]
    status: Mapped[str] = mapped_column(String(20))
    # People are not foreign keys, because deleting an account may not change this record.
    submitted_by_user_id: Mapped[uuid.UUID]

    # The approved copy.
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    approved_by_user_id: Mapped[uuid.UUID | None]
    # Empty once the thread's text, which it repeated, was deleted before it was published.
    text: Mapped[str | None] = mapped_column(Text)
    fingerprint: Mapped[str | None] = mapped_column(String(64))
    # Of the verification it was approved with.
    outcome: Mapped[str | None] = mapped_column(String(20))
    poster_id: Mapped[uuid.UUID | None]
    poster_name: Mapped[str | None] = mapped_column(String(200))
    reddit_username: Mapped[str | None] = mapped_column(String(20))
    disclosure: Mapped[str | None] = mapped_column(Text)
    # Whether it counts towards the daily limit.
    mentions_product: Mapped[bool | None]

    # The last time the publisher was given the text to post.
    opened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Why it was sent back, or what ended it.
    comment: Mapped[str | None] = mapped_column(Text)
    end_reason: Mapped[str | None] = mapped_column(String(20))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_by_user_id: Mapped[uuid.UUID | None]


class ReplyLimit(OrganizationOwned, Timestamps, Base):
    """An organization's own daily limit. Without a row, the default applies."""

    __tablename__ = "reply_limits"
    __table_args__ = (
        UniqueConstraint("organization_id"),
        CheckConstraint("daily_product_replies BETWEEN 0 AND 20", name="valid_daily_limit"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # Replies that name the product, for each publisher and day (UTC).
    daily_product_replies: Mapped[int]
