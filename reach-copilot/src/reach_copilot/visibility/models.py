"""AI visibility tables."""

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
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, validates

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.profile.text import make_key
from reach_copilot.tenancy import OrganizationOwned

MAX_QUESTION_LENGTH = 300


class ResultStatus(enum.StrEnum):
    PENDING = "pending"
    ANSWERED = "answered"
    # The engine gave no usable answer. This says nothing about the brand.
    FAILED = "failed"


class Sentiment(enum.StrEnum):
    """How an answer speaks about the brand."""

    NEUTRAL = "neutral"
    POSITIVE = "positive"
    NEGATIVE = "negative"
    # The answer says nothing about it.
    NONE = "none"


class BuyerQuestion(OrganizationOwned, Timestamps, Base):
    """A question to ask the engines each week. Set `text`; `key` follows from it."""

    __tablename__ = "ai_visibility_questions"
    __table_args__ = (UniqueConstraint("organization_id", "key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    text: Mapped[str] = mapped_column(String(MAX_QUESTION_LENGTH))
    key: Mapped[str] = mapped_column(Text)
    # False while paused.
    active: Mapped[bool] = mapped_column(default=True, server_default=true())

    @validates("text")
    def set_key(self, _name: str, text: str) -> str:
        self.key = make_key(text)
        return text


class VisibilityRun(OrganizationOwned, Timestamps, Base):
    """One organization's check for one week, such as "2026-W53"."""

    __tablename__ = "ai_visibility_runs"
    __table_args__ = (
        UniqueConstraint("organization_id", "week"),
        UniqueConstraint("organization_id", "id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    week: Mapped[str] = mapped_column(String(8))


class VisibilityResult(OrganizationOwned, Timestamps, Base):
    """What one engine said to one question in one week.

    It keeps its own copy of the question, so editing or removing a question does not change
    what was measured. An edited question counts as a new one.
    """

    __tablename__ = "ai_visibility_results"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "run_id"],
            ["ai_visibility_runs.organization_id", "ai_visibility_runs.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("run_id", "engine", "question_key"),
        UniqueConstraint("organization_id", "id"),
        CheckConstraint("status IN ('pending', 'answered', 'failed')", name="valid_status"),
        CheckConstraint(
            "(status = 'answered') = ((answer IS NOT NULL OR answer_deleted_at IS NOT NULL)"
            " AND asked_at IS NOT NULL"
            " AND brand_mentioned IS NOT NULL AND competitors IS NOT NULL)",
            name="complete_answer",
        ),
        CheckConstraint(
            "brand_sentiment IN ('neutral', 'positive', 'negative', 'none')",
            name="valid_sentiment",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    run_id: Mapped[uuid.UUID]
    engine: Mapped[str] = mapped_column(String(20))
    question: Mapped[str] = mapped_column(String(MAX_QUESTION_LENGTH))
    question_key: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20))
    asked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    model: Mapped[str | None] = mapped_column(String(200))
    answer: Mapped[str | None] = mapped_column(Text)
    # Set when the text was removed because its engine's answers may not be kept for long.
    answer_deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Where the answer cites its sources: [{"source", "start", "end"}]. `source` is the
    # position of the citation, `start` and `end` count characters of the answer.
    citation_marks: Mapped[list[dict[str, int]] | None] = mapped_column(JSONB(none_as_null=True))
    # None if the engine did not say.
    searched_web: Mapped[bool | None]
    error: Mapped[str | None] = mapped_column(String(200))
    brand_mentioned: Mapped[bool | None]
    # 1 when the brand was named before every competitor.
    brand_position: Mapped[int | None]
    # None when it could not be judged.
    brand_sentiment: Mapped[str | None] = mapped_column(String(10))
    # Every competitor checked for: [{"name", "mentioned", "position"}]. One that is not in
    # the list was not being tracked at the time, which is different from not mentioned.
    competitors: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))


class Citation(OrganizationOwned, Timestamps, Base):
    """A source an engine gave for an answer."""

    __tablename__ = "ai_visibility_citations"
    __table_args__ = (
        ForeignKeyConstraint(
            ["organization_id", "result_id"],
            ["ai_visibility_results.organization_id", "ai_visibility_results.id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("result_id", "position"),
        Index(
            "ix_ai_visibility_citations_thread",
            "organization_id",
            "thread_platform",
            "thread_external_id",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    result_id: Mapped[uuid.UUID]
    position: Mapped[int]
    url: Mapped[str] = mapped_column(Text)
    domain: Mapped[str] = mapped_column(String(253))
    # Empty when the organization's website was not known.
    own_site: Mapped[bool | None]
    # Set when the source is a thread, matching `ThreadIdentity`.
    thread_platform: Mapped[str | None] = mapped_column(String(20))
    thread_external_id: Mapped[str | None] = mapped_column(String(50))
    community: Mapped[str | None] = mapped_column(String(50))
