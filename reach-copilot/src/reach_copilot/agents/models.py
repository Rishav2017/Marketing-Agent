"""Tables of the shared approval gate."""

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class DraftStatus(enum.StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"


class AgentTask(OrganizationOwned, Timestamps, Base):
    """One piece of work a person gave an agent. The same key never starts it twice."""

    __tablename__ = "agent_tasks"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        UniqueConstraint("organization_id", "agent", "key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    agent: Mapped[str] = mapped_column(String(50))
    key: Mapped[str] = mapped_column(String(200))
    objective: Mapped[dict[str, Any]] = mapped_column(JSONB)
    config: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # People and runs are not foreign keys: deleting them may not change this record.
    started_by_user_id: Mapped[uuid.UUID]
    job_run_id: Mapped[uuid.UUID | None]


class AgentDraft(OrganizationOwned, Timestamps, Base):
    """What an agent wrote. Only drafts.py changes its status, and nothing changes its text."""

    __tablename__ = "agent_drafts"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        UniqueConstraint("organization_id", "task_id", "position"),
        ForeignKeyConstraint(
            ["organization_id", "task_id"],
            ["agent_tasks.organization_id", "agent_tasks.id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("status IN ('pending', 'approved', 'rejected')", name="valid_status"),
        CheckConstraint(
            "(status = 'pending') = (decided_at IS NULL)"
            " AND num_nulls(decided_at, decided_by_user_id) IN (0, 2)"
            " AND (status = 'rejected') = (comment IS NOT NULL)",
            name="decided_as_a_whole",
        ),
        Index("ix_agent_drafts_list", "organization_id", "status", "created_at", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    task_id: Mapped[uuid.UUID]
    position: Mapped[int]
    agent: Mapped[str] = mapped_column(String(50))
    agent_version: Mapped[int]
    title: Mapped[str] = mapped_column(String(300))
    text: Mapped[str] = mapped_column(Text)
    citations: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    # The cited facts, as they were when the draft was written.
    facts: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    problems: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(20), default=DraftStatus.PENDING)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_by_user_id: Mapped[uuid.UUID | None]
    comment: Mapped[str | None] = mapped_column(Text)
