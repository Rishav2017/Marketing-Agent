"""Usage tables."""

import enum
import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import CheckConstraint, ForeignKey, Index, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class Operation(enum.StrEnum):
    SEARCH = "search"
    AI = "ai"
    EMBEDDING = "embedding"
    VISIBILITY_CHECK = "visibility_check"


class UsageRecord(OrganizationOwned, Timestamps, Base):
    """One piece of paid work, also when it failed. Never changed afterwards."""

    __tablename__ = "usage_records"
    __table_args__ = (
        Index("ix_usage_records_organization_id_created_at", "organization_id", "created_at"),
        CheckConstraint(
            "operation IN ('search', 'ai', 'embedding', 'visibility_check')",
            name="valid_operation",
        ),
        CheckConstraint("quantity > 0", name="counts_something"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    operation: Mapped[str] = mapped_column(String(20))
    # What the AI was asked for: a `Purpose`. Empty for other operations.
    purpose: Mapped[str | None] = mapped_column(String(20))
    # The model that answered, or the service if it has no models.
    model: Mapped[str] = mapped_column(String(200))
    # 1, or the number of requests for a search, because each of those counts.
    quantity: Mapped[int]
    # All attempts together. Empty if unknown for every attempt.
    input_tokens: Mapped[int | None]
    output_tokens: Mapped[int | None]
    # In US dollars, at the price of that day. Empty if unknown, which is not the same as 0.
    cost_usd: Mapped[Decimal | None] = mapped_column(Numeric(14, 8))
    succeeded: Mapped[bool]


class UsageHold(OrganizationOwned, Timestamps, Base):
    """Room kept for work that was allowed and is not recorded yet. See limits.py."""

    __tablename__ = "usage_holds"
    __table_args__ = (CheckConstraint("amount > 0", name="holds_something"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    meter: Mapped[str] = mapped_column(String(40))
    amount: Mapped[int]


class ActiveDay(OrganizationOwned, Timestamps, Base):
    """A member used the app on this day (UTC)."""

    __tablename__ = "usage_active_days"
    __table_args__ = (UniqueConstraint("organization_id", "day", "user_id"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    day: Mapped[date]
