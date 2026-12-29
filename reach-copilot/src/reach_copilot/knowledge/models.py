"""Knowledge base tables.

A source has at most two versions: the ready one, which searches use, and the newest attempt
to index it, which is waiting, running or failed. When an attempt succeeds it replaces the
ready version in one transaction, so every saved chunk belongs to a complete document.
"""

import enum
import uuid
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    Computed,
    DateTime,
    ForeignKeyConstraint,
    Index,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import TSVECTOR
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.knowledge.vectors import HalfVector
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned

# Fixed by the column. A model with another dimension needs a migration.
DIMENSION = 1024
# "english" drops common words and endings. It still finds names and codes in any language.
SEARCH_CONFIG = "english"


class SourceKind(enum.StrEnum):
    FILE = "file"
    WEB_PAGE = "web_page"
    TEXT = "text"


class Category(enum.StrEnum):
    WEBSITE = "website"
    PRODUCT_DOCS = "product_docs"
    FAQ = "faq"
    INTERNAL = "internal"  # internal content approved for use in replies


class Status(enum.StrEnum):
    QUEUED = "queued"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"


def one_of(column: str, values: type[enum.StrEnum]) -> str:
    return "{} IN ({})".format(column, ", ".join(f"'{value}'" for value in values))


class KnowledgeSource(OrganizationOwned, Timestamps, Base):
    __tablename__ = "knowledge_sources"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        UniqueConstraint("organization_id", "content_key"),
        CheckConstraint(one_of("kind", SourceKind), name="valid_kind"),
        CheckConstraint(one_of("category", Category), name="valid_category"),
        CheckConstraint(
            "(kind = 'web_page') = (url IS NOT NULL)"
            " AND (kind = 'web_page') = (original IS NULL)"
            " AND (original IS NULL) = (size_bytes IS NULL)",
            name="url_or_original",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    kind: Mapped[str] = mapped_column(String(20))
    category: Mapped[str] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(Text)
    url: Mapped[str | None] = mapped_column(Text)
    # A hash of the content or the page address, so nothing is added twice.
    content_key: Mapped[str] = mapped_column(String(64))
    # The uploaded bytes or pasted text, needed to index again. Pages are fetched again.
    # Loaded only when asked for.
    original: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    size_bytes: Mapped[int | None]


class KnowledgeVersion(OrganizationOwned, Timestamps, Base):
    """One indexing of a source."""

    __tablename__ = "knowledge_versions"
    __table_args__ = (
        UniqueConstraint("organization_id", "id"),
        ForeignKeyConstraint(
            ["organization_id", "source_id"],
            ["knowledge_sources.organization_id", "knowledge_sources.id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(one_of("status", Status), name="valid_status"),
        CheckConstraint(
            "(status = 'failed') = (error_code IS NOT NULL)"
            " AND (status = 'failed') = (error_message IS NOT NULL)",
            name="failed_with_reason",
        ),
        CheckConstraint("(status = 'ready') = (indexed_at IS NOT NULL)", name="ready_with_time"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    source_id: Mapped[uuid.UUID]
    status: Mapped[str] = mapped_column(String(20), default=Status.QUEUED)
    attempts: Mapped[int] = mapped_column(default=0)
    # Both are safe to show the customer.
    error_code: Mapped[str | None] = mapped_column(String(50))
    error_message: Mapped[str | None] = mapped_column(Text)
    indexed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


Index(
    "uq_knowledge_versions_ready",
    KnowledgeVersion.source_id,
    unique=True,
    postgresql_where=KnowledgeVersion.status == Status.READY,
)
Index(
    "uq_knowledge_versions_attempt",
    KnowledgeVersion.source_id,
    unique=True,
    postgresql_where=KnowledgeVersion.status != Status.READY,
)


class KnowledgeChunk(OrganizationOwned, Timestamps, Base):
    """A passage that can be found. There is no vector index on purpose: see search.py.

    Migration 0012 stores the vector and the words inside the row, and Postgres moves the text
    out of it. Searches read every row, and this makes them about four times as fast.
    """

    __tablename__ = "knowledge_chunks"
    __table_args__ = (
        UniqueConstraint("version_id", "position"),
        ForeignKeyConstraint(
            ["organization_id", "version_id"],
            ["knowledge_versions.organization_id", "knowledge_versions.id"],
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    version_id: Mapped[uuid.UUID]
    position: Mapped[int]  # 0 for the first chunk of the document
    heading: Mapped[str | None] = mapped_column(Text)
    page: Mapped[int | None]
    text: Mapped[str] = mapped_column(Text)
    # Vectors from different models cannot be compared.
    embedding_model: Mapped[str] = mapped_column(String(100))
    embedding: Mapped[Sequence[float]] = mapped_column(HalfVector(DIMENSION), deferred=True)
    search_words: Mapped[str] = mapped_column(
        TSVECTOR,
        Computed(f"strip(to_tsvector('{SEARCH_CONFIG}', text))", persisted=True),
        deferred=True,
    )
