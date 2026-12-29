"""Tables about the scans themselves. What they find is in threads/models.py."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Text, UniqueConstraint, false
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class DiscoverySettings(OrganizationOwned, Timestamps, Base):
    """At most one per organization. Without one, discovery is not paused."""

    __tablename__ = "discovery_settings"
    __table_args__ = (UniqueConstraint("organization_id"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # No scan starts while this is true. One that is running finishes.
    paused: Mapped[bool] = mapped_column(default=False, server_default=false())


class RankingSearch(OrganizationOwned, Timestamps, Base):
    """When a search last ran successfully, also if it found no threads.

    Without this, a thread in a search's first results would look like one that just got there.
    """

    __tablename__ = "ranking_searches"
    __table_args__ = (UniqueConstraint("organization_id", "query_key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    query_key: Mapped[str] = mapped_column(Text)  # as in search_queries.key
    last_checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
