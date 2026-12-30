"""Tables for notifications and each member's choices about them."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


def owned_by_member() -> ForeignKeyConstraint:
    """Removing a member removes their rows."""
    return ForeignKeyConstraint(
        ["organization_id", "user_id"],
        ["organization_members.organization_id", "organization_members.user_id"],
        ondelete="CASCADE",
    )


class Notification(OrganizationOwned, Timestamps, Base):
    """One event, told to one member. Write it with `notify`."""

    __tablename__ = "notifications"
    __table_args__ = (
        owned_by_member(),
        UniqueConstraint("organization_id", "user_id", "kind", "dedupe_key"),
        Index("ix_notifications_newest", "organization_id", "user_id", "created_at", "id"),
        # Keeps the unread count cheap.
        Index(
            "ix_notifications_unread",
            "organization_id",
            "user_id",
            postgresql_where=text("read_at IS NULL"),
        ),
        Index(
            "ix_notifications_email_due",
            "email_due_at",
            postgresql_where=text("email_due_at IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(String(50))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    dedupe_key: Mapped[str] = mapped_column(String(200))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When to try the email next. Empty when none is wanted, or an attempt took it.
    email_due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    email_attempts: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    emailed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class NotificationPreference(OrganizationOwned, Timestamps, Base):
    """A member's own choice for one kind. Without a row, the kind's default applies."""

    __tablename__ = "notification_preferences"
    __table_args__ = (
        owned_by_member(),
        UniqueConstraint("organization_id", "user_id", "kind"),
        CheckConstraint("delivery IN ('off', 'in_app', 'in_app_and_email')", name="valid_delivery"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(String(50))
    delivery: Mapped[str] = mapped_column(String(20))
