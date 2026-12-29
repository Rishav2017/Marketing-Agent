"""Tables of the Reply Studio.

A project is the work on one thread's reply. It has at most three drafts: two written by the AI
and one written by a person. A draft is a list of revisions, and the highest number counts.

What was drawn from the thread's text goes with that text. When it is deleted or replaced, a
trigger on `thread_content` (migration 0023) removes the research and the verifications. When it
is deleted, the trigger also empties every revision that repeats its words. So a later record of
an approval or a published reply must copy the text and outcome it needs.
"""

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
    false,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned


class DraftKind(enum.StrEnum):
    ANSWER = "answer"  # straight to the answer, never written with the product
    COMPARISON = "comparison"  # weighs the choices; names the product where that is allowed
    OWN = "own"  # started by a person


class Change(enum.StrEnum):
    """How a revision came about."""

    DRAFTED = "drafted"
    REGENERATED = "regenerated"
    SHORTENED = "shortened"
    EXPANDED = "expanded"
    TONE_CHANGED = "tone_changed"
    WRITTEN = "written"
    EDITED = "edited"
    EXPERIENCE_ADDED = "experience_added"


def one_of(column: str, values: type[enum.StrEnum]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


def belongs_to(column: str, table: str) -> ForeignKeyConstraint:
    return ForeignKeyConstraint(
        ["organization_id", column],
        [f"{table}.organization_id", f"{table}.id"],
        ondelete="CASCADE",
    )


class ReplyProject(OrganizationOwned, Timestamps, Base):
    __tablename__ = "reply_projects"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        UniqueConstraint("organization_id", "thread_id"),
        belongs_to("thread_id", "discovered_threads"),
        ForeignKeyConstraint(
            ["organization_id", "poster_id"], ["posters.organization_id", "posters.id"]
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    thread_id: Mapped[uuid.UUID]
    # Who will post the reply. Their disclosure statement goes into it.
    poster_id: Mapped[uuid.UUID | None]
    # Whether a person said that this thread is the subreddit's promotional thread.
    in_promotional_thread: Mapped[bool] = mapped_column(default=False, server_default=false())
    # The newest job that prepares the research and both drafts.
    # Not a foreign key, like JobRun.result_id: look it up through an organization session.
    run_id: Mapped[uuid.UUID | None]


class ReplyPassage(OrganizationOwned, Base):
    """A knowledge base passage that was given to the AI, as it was then.

    A copy, because indexing a source again replaces its chunks. It goes with its source.
    """

    __tablename__ = "reply_passages"
    __table_args__ = (
        UniqueConstraint("organization_id", "project_id", "chunk_id"),
        belongs_to("project_id", "reply_projects"),
        belongs_to("source_id", "knowledge_sources"),
        Index("ix_reply_passages_source_id", "organization_id", "source_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID]
    source_id: Mapped[uuid.UUID]
    chunk_id: Mapped[uuid.UUID]  # the chunk may be gone by now
    heading: Mapped[str | None] = mapped_column(Text)
    page: Mapped[int | None]
    text: Mapped[str] = mapped_column(Text)
    # The last time it was given to the AI.
    given_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ThreadResearch(OrganizationOwned, Timestamps, Base):
    """What the AI found out about the thread. One for each project."""

    __tablename__ = "thread_research"
    __table_args__ = (
        UniqueConstraint("organization_id", "project_id"),
        belongs_to("project_id", "reply_projects"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID]
    # A `Findings` as JSON.
    findings: Mapped[dict[str, Any]] = mapped_column(JSONB)
    model: Mapped[str] = mapped_column(String(200))
    prompt_version: Mapped[int]


class ReplyDraft(OrganizationOwned, Timestamps, Base):
    __tablename__ = "reply_drafts"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        UniqueConstraint("organization_id", "project_id", "kind"),
        belongs_to("project_id", "reply_projects"),
        CheckConstraint(one_of("kind", DraftKind), name="valid_kind"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID]
    kind: Mapped[str] = mapped_column(String(20))
    # The newest job that rewrites or verifies this draft.
    # Not a foreign key, like JobRun.result_id: look it up through an organization session.
    run_id: Mapped[uuid.UUID | None]


class ReplyRevision(OrganizationOwned, Base):
    """One version of a draft's text. A trigger refuses every change but emptying it."""

    __tablename__ = "reply_revisions"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        # Also what stops two people from saving the same next version.
        UniqueConstraint("organization_id", "draft_id", "number"),
        belongs_to("draft_id", "reply_drafts"),
        CheckConstraint(one_of("change", Change), name="valid_change"),
        CheckConstraint("number > 0", name="positive_number"),
        CheckConstraint(
            "(change IN ('written', 'edited', 'experience_added')) = (model IS NULL)"
            " AND (model IS NULL) = (prompt_version IS NULL)",
            name="model_when_by_ai",
        ),
        CheckConstraint("text IS NOT NULL OR repeats_thread", name="empty_only_if_it_repeats"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    draft_id: Mapped[uuid.UUID]
    number: Mapped[int]
    change: Mapped[str] = mapped_column(String(20))
    # Empty once the thread's text, which it repeated, was deleted.
    text: Mapped[str | None] = mapped_column(Text)
    repeats_thread: Mapped[bool]
    # The person's own words about their experience, while they stand in the text unchanged.
    experience: Mapped[str | None] = mapped_column(Text)
    # A list of `Source`: which sentences rest on which `ReplyPassage`.
    sources: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    # A list of `Problem`: what our rules still found wrong when the AI wrote it.
    problems: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    # Who wrote it, or who asked the AI for it. Not a foreign key, because deleting an account
    # may not change this row.
    created_by_user_id: Mapped[uuid.UUID | None]
    model: Mapped[str | None] = mapped_column(String(200))
    prompt_version: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ReplyVerification(OrganizationOwned, Base):
    """One independent check of a revision. The newest counts, while its basis is the same."""

    __tablename__ = "reply_verifications"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        belongs_to("revision_id", "reply_revisions"),
        Index("ix_reply_verifications_newest", "organization_id", "revision_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    revision_id: Mapped[uuid.UUID]
    outcome: Mapped[str] = mapped_column(String(20))
    # Of the exact text that was checked.
    fingerprint: Mapped[str] = mapped_column(String(64))
    # Of everything it was checked against: policy, poster, thread, names and facts.
    basis: Mapped[str] = mapped_column(String(64))
    # A `Verification` as JSON.
    result: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # clock_timestamp, so that two checks in one transaction keep their order.
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )
