"""Tables for scores and for each organization's weights."""

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    String,
    Text,
    UniqueConstraint,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.scoring.assessment import INTENT_LEVELS, IntentLevel, IntentType
from reach_copilot.tenancy import OrganizationOwned


class BasedOn(enum.StrEnum):
    """What the AI read."""

    SNIPPET = "snippet"
    FULL_TEXT = "full_text"


class ThreadScore(OrganizationOwned, Timestamps, Base):
    """The current score of one thread. A new assessment replaces the earlier one.

    Only the current score is used anywhere. Keeping old ones would add a row for every daily
    change in age or position, and keep AI sentences about threads that people rejected.
    """

    __tablename__ = "thread_scores"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "thread_id"],
            ["discovered_threads.organization_id", "discovered_threads.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("organization_id", "thread_id"),
        CheckConstraint("based_on IN ('snippet', 'full_text')", name="valid_based_on"),
        CheckConstraint("total BETWEEN 0 AND 100", name="valid_total"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    thread_id: Mapped[uuid.UUID]

    # What the AI said. Kept so that totals can be calculated again without asking it.
    intent_type: Mapped[str] = mapped_column(String(50))
    buyer_intent: Mapped[int]
    product_relevance: Mapped[int]
    problem_alignment: Mapped[int]
    audience_fit: Mapped[int]
    # Empty once the full text it was drawn from is deleted or replaced: triggers on
    # `thread_content` (migration 0039) do that. The ratings stay.
    reason: Mapped[str | None] = mapped_column(Text)
    model: Mapped[str] = mapped_column(String(200))
    prompt_version: Mapped[int]
    based_on: Mapped[str] = mapped_column(String(20))
    # When the AI was asked.
    assessed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    # What code calculated from it. `breakdown` is a list of DimensionScore as JSON.
    total: Mapped[int]
    is_opportunity: Mapped[bool]
    breakdown: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    rules_version: Mapped[int]

    # The facts used in that calculation. It is repeated once any of them has changed.
    weights_version: Mapped[int]
    google_position: Mapped[int | None]
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When the thread's age reaches the next step. Empty if it never will.
    recency_changes_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # False for a high-intent opportunity that nobody was notified about yet.
    announced: Mapped[bool] = mapped_column(default=True, server_default=true())

    @property
    def intent_level(self) -> IntentLevel:
        return INTENT_LEVELS[IntentType(self.intent_type)]


class SavedWeights(OrganizationOwned, Timestamps, Base):
    """An organization's own weights. Without a row it uses the defaults, as version 0."""

    __tablename__ = "scoring_weights"
    __table_args__ = (UniqueConstraint("organization_id"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # A `ScoringWeights` as JSON.
    weights: Mapped[dict[str, int]] = mapped_column(JSONB)
    version: Mapped[int]
