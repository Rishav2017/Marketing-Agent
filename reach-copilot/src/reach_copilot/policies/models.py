"""Policy tables.

Both are keyed by the subreddit's name, not by its row in the profile's list. That list says
where to search; a policy says how to reply. Taking a subreddit off the list therefore changes
nothing here: its policy stays in force and keeps its review date, whether or not the
subreddit is added again. The policy overview shows unlisted subreddits too, so a policy in
force is never hidden.
"""

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.policies.policy import ConfirmedPolicy
from reach_copilot.tenancy import OrganizationOwned


class ProposalStatus(enum.StrEnum):
    PENDING = "pending"  # the AI has not finished
    READY = "ready"
    FAILED = "failed"  # no AI answer, so everything is left for the Admin


class SavedProposal(OrganizationOwned, Timestamps, Base):
    """Pasted rules and what was recommended from them. Only the newest can be confirmed."""

    __tablename__ = "policy_proposals"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        CheckConstraint("status IN ('pending', 'ready', 'failed')", name="valid_status"),
        CheckConstraint(
            "(status = 'pending') = (recommendation IS NULL)"
            " AND (status = 'pending') = (rules_version IS NULL)",
            name="recommendation_when_finished",
        ),
        Index("ix_policy_proposals_newest", "organization_id", "subreddit", "created_at", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    subreddit: Mapped[str] = mapped_column(String(21))
    rules_text: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default=ProposalStatus.PENDING)
    # A `Recommendation`. Also set after a failure, so that an Admin can continue by hand.
    recommendation: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    rules_version: Mapped[int | None]
    # Both empty when no AI answer was used.
    model: Mapped[str | None] = mapped_column(String(200))
    prompt_version: Mapped[int | None]
    proposed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )


class PolicyVersion(OrganizationOwned, Base):
    """A policy an Admin confirmed. The highest version of a subreddit is the current one.

    Triggers refuse changes, so there is no updated_at. Versions go only when their whole
    organization is deleted.
    """

    __tablename__ = "subreddit_policies"
    __table_args__ = (
        # Also what stops two people from confirming the same next version.
        UniqueConstraint("organization_id", "subreddit", "version"),
        ForeignKeyConstraint(
            ["organization_id", "proposal_id"],
            ["policy_proposals.organization_id", "policy_proposals.id"],
        ),
        CheckConstraint("version > 0", name="positive_version"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    subreddit: Mapped[str] = mapped_column(String(21))
    version: Mapped[int]
    proposal_id: Mapped[uuid.UUID]
    policy: Mapped[dict[str, Any]] = mapped_column(JSONB)
    rules_text: Mapped[str] = mapped_column(Text)
    notes: Mapped[dict[str, str]] = mapped_column(JSONB)
    last_reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Not a foreign key, because deleting an account may not change this row.
    confirmed_by_user_id: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    def to_confirmed(self) -> ConfirmedPolicy:
        """Checks every quote against the rules again."""
        return ConfirmedPolicy.model_validate(
            {
                "policy": self.policy,
                "rules_text": self.rules_text,
                "notes": self.notes,
                "last_reviewed_at": self.last_reviewed_at,
            }
        )
