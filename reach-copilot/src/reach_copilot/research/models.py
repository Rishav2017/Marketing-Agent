"""The research tools of an organization."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Integer, LargeBinary, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned

MAX_NAME_LENGTH = 80
MAX_ADDRESS_LENGTH = 500
MAX_PROBLEM_LENGTH = 300


class ResearchTool(OrganizationOwned, Timestamps, Base):
    __tablename__ = "research_tools"
    __table_args__ = (UniqueConstraint("organization_id", "address"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(MAX_NAME_LENGTH))
    address: Mapped[str] = mapped_column(String(MAX_ADDRESS_LENGTH))
    # The lowest is asked first.
    position: Mapped[int] = mapped_column(Integer)
    # Scans leave it out until someone signs in to it.
    needs_sign_in: Mapped[bool]
    # Its access key, or what a sign-in gave us. See access.py.
    access_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)
    # A sign-in that was started and not finished.
    sign_in_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary)
    last_worked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Our own words about its last failure. Empty once it works again.
    problem: Mapped[str | None] = mapped_column(String(MAX_PROBLEM_LENGTH))
