"""Tables that hold a finished export until it is downloaded.

The file is kept in Postgres because web and worker processes need not share a disk. It is cut
into pieces, so that neither ever holds the whole file in memory.
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    LargeBinary,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class DataExport(OrganizationOwned, Timestamps, Base):
    """One ZIP file with an organization's data. A job deletes it once it has expired."""

    __tablename__ = "data_exports"
    __table_args__ = (UniqueConstraint("organization_id", "id"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # Empty until the file is complete.
    size_bytes: Mapped[int | None] = mapped_column(BigInteger)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class DataExportPiece(OrganizationOwned, Timestamps, Base):
    __tablename__ = "data_export_pieces"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "export_id"],
            ["data_exports.organization_id", "data_exports.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("organization_id", "export_id", "position"),
        CheckConstraint("position >= 0", name="valid_position"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    export_id: Mapped[uuid.UUID]
    position: Mapped[int]
    data: Mapped[bytes] = mapped_column(LargeBinary)
