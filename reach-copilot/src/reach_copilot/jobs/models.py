"""Database table for following background jobs."""

import enum
import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class RunStatus(enum.StrEnum):
    QUEUED = "queued"  # Waiting for its first attempt or for a retry.
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


UNFINISHED = (RunStatus.QUEUED, RunStatus.RUNNING)


class JobRun(OrganizationOwned, Timestamps, Base):
    """One piece of background work that people can follow.

    Shown to customers. It holds codes and our own fixed sentences, never customer text
    or exception text. jobs/runs.py is the only place that changes it.
    """

    __tablename__ = "job_runs"
    __table_args__ = (
        CheckConstraint(
            "status IN ({})".format(", ".join(f"'{status}'" for status in RunStatus)),
            name="valid_status",
        ),
        CheckConstraint(
            "(status = 'failed') = (error_code IS NOT NULL AND error_message IS NOT NULL)",
            name="failed_has_error",
        ),
        Index("ix_job_runs_organization_id_created_at_id", "organization_id", "created_at", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(String(100))  # The job's name.
    status: Mapped[str] = mapped_column(String(20), default=RunStatus.QUEUED)
    step: Mapped[str | None] = mapped_column(String(50))
    done: Mapped[int | None]
    total: Mapped[int | None]
    error_code: Mapped[str | None] = mapped_column(String(50))
    error_message: Mapped[str | None] = mapped_column(String(300))
    started_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    # The kind decides which table this is in, so it has no foreign key. Look it up through
    # an organization session, like any other ID.
    result_id: Mapped[uuid.UUID | None]
    # Only the newest attempt may report progress or finish.
    attempts: Mapped[int] = mapped_column(default=0)
    # An unfinished run past this time was lost and counts as failed.
    deadline_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
