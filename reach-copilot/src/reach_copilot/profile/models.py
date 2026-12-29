"""Profile tables."""

import enum
import uuid
from typing import Any

from sqlalchemy import CheckConstraint, String, Text, UniqueConstraint, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, validates
from sqlalchemy.schema import SchemaItem

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.profile.text import make_key
from reach_copilot.tenancy import OrganizationOwned


class Origin(enum.StrEnum):
    """Where a confirmed fact came from."""

    WEBSITE = "website"
    AI_SUGGESTION = "ai_suggestion"
    USER = "user"
    # Search queries only: built from the keywords and competitors.
    GENERATED = "generated"


ORIGIN_SQL = "origin IN ({})".format(", ".join(f"'{origin}'" for origin in Origin))


class Product(OrganizationOwned, Timestamps, Base):
    """What the organization sells. The API uses one per organization, the oldest.

    `facts` holds a `ProductFacts` as JSON. The facts are always read and saved together
    under one version, and nothing searches inside them, so separate rows would add
    joins and gain nothing. Read them with `ProductFacts.model_validate(product.facts)`.
    """

    __tablename__ = "products"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    facts: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # Goes up with each save, so an edit based on an older copy is refused.
    version: Mapped[int]


class ProfileItem(OrganizationOwned, Timestamps):
    """Shared by the four lists. Set `text`; `key` follows from it."""

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    text: Mapped[str] = mapped_column(String(200))
    key: Mapped[str] = mapped_column(Text)
    origin: Mapped[str] = mapped_column(String(20))
    # False while paused.
    active: Mapped[bool] = mapped_column(default=True, server_default=true())

    @declared_attr.directive
    def __table_args__(cls) -> tuple[SchemaItem, ...]:
        return (
            UniqueConstraint("organization_id", "key"),
            CheckConstraint(ORIGIN_SQL, name="valid_origin"),
        )

    @validates("text")
    def set_key(self, _name: str, text: str) -> str:
        self.key = make_key(text)
        return text


class Competitor(ProfileItem, Base):
    __tablename__ = "competitors"


class Keyword(ProfileItem, Base):
    __tablename__ = "keywords"


class SearchQuery(ProfileItem, Base):
    """A buyer search to run, written by hand or generated."""

    __tablename__ = "search_queries"


class Subreddit(ProfileItem, Base):
    """`text` is the bare name in lower case, as in `ThreadIdentity.community`."""

    __tablename__ = "subreddits"


class RemovedSearchQuery(OrganizationOwned, Timestamps, Base):
    """A query someone removed. Generating queries again must not bring it back."""

    __tablename__ = "removed_search_queries"
    __table_args__ = (UniqueConstraint("organization_id", "key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    key: Mapped[str] = mapped_column(Text)


class SuggestionStatus(enum.StrEnum):
    RUNNING = "running"
    READY = "ready"
    FAILED = "failed"


class ProfileSuggestion(OrganizationOwned, Timestamps, Base):
    """What the AI found on a website, waiting for a person. Nothing here is confirmed.

    An organization has at most one. A new attempt gets a new row and id, so an older job
    that is still running cannot write over it.
    """

    __tablename__ = "profile_suggestions"
    __table_args__ = (
        UniqueConstraint("organization_id"),
        CheckConstraint(
            "status IN ('running', 'ready', 'failed')"
            " AND (status = 'ready') = (result IS NOT NULL)"
            " AND (status = 'failed') = (error_code IS NOT NULL)",
            name="valid_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    website_url: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default=SuggestionStatus.RUNNING)
    # A fixed code, never text from the website or the AI.
    error_code: Mapped[str | None] = mapped_column(String(40))
    # A `SuggestionResult` as JSON.
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
