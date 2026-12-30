"""The audit log's table."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, DateTime, Identity, Index, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.tenancy import OrganizationOwned


class AuditLog(OrganizationOwned, Base):
    """One thing that happened. Write it with the functions in record.py.

    Triggers in migration 0006 refuse changes, so there is no updated_at. Entries go only
    when their whole organization is deleted.
    """

    __tablename__ = "audit_logs"
    __table_args__ = (
        CheckConstraint(
            "(actor_user_id IS NULL) = (actor_email IS NULL)", name="actor_id_with_email"
        ),
        Index("ix_audit_logs_newest", "organization_id", "number"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # The order of the entries, because a server's clock may be set back. It counts for all
    # organizations together, so never show it.
    number: Mapped[int] = mapped_column(BigInteger, Identity(always=True))
    # The real time, not the transaction's start.
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )
    # Not a foreign key, so the entry survives the person's account. Empty for the system.
    actor_user_id: Mapped[uuid.UUID | None]
    actor_email: Mapped[str | None] = mapped_column(String(320))
    action: Mapped[str] = mapped_column(String(50))
    target_type: Mapped[str] = mapped_column(String(50))
    target_id: Mapped[uuid.UUID]
    details: Mapped[dict[str, Any]] = mapped_column(JSONB)
