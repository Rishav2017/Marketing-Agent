"""The table that remembers when each search was last limited to the past day and week."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class FreshCheck(OrganizationOwned, Timestamps, Base):
    """Until when one search's recent threads are known. Decides which searches to pay for."""

    __tablename__ = "fresh_checks"
    __table_args__ = (UniqueConstraint("organization_id", "query_key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    query_key: Mapped[str] = mapped_column(Text)  # as in search_queries.key
    day_checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    week_checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
