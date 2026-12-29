"""Tables for the team area."""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import ROLE_LIST_SQL, Timestamps
from reach_copilot.tenancy import OrganizationOwned


class Invitation(OrganizationOwned, Timestamps, Base):
    """An offer to join. It is open until it is accepted; revoking deletes it."""

    __tablename__ = "invitations"
    __table_args__ = (
        # Removing a member also deletes the invitations they sent, so nobody can come
        # back through one.
        ForeignKeyConstraint(
            ["organization_id", "invited_by"],
            ["organization_members.organization_id", "organization_members.user_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(f"cardinality(roles) > 0 AND roles <@ {ROLE_LIST_SQL}", name="valid_roles"),
        Index(
            "uq_invitations_open_email",
            "organization_id",
            "email",
            unique=True,
            postgresql_where=text("accepted_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320))  # lower case, as in users
    roles: Mapped[list[str]] = mapped_column(ARRAY(String(20)))
    # The user ID of the member who sent it last.
    invited_by: Mapped[uuid.UUID]
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Kept after joining, so opening the link again still works for that member.
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
