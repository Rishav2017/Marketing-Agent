"""Database tables."""

import enum
import uuid
from datetime import date, datetime
from typing import TYPE_CHECKING

from fastapi_users_db_sqlalchemy import SQLAlchemyBaseUserTableUUID
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, validates

from reach_copilot.db import Base
from reach_copilot.tenancy import OrganizationOwned


class Role(enum.StrEnum):
    OWNER = "owner"
    ADMIN = "admin"
    RESEARCHER = "researcher"
    REVIEWER = "reviewer"
    PUBLISHER = "publisher"
    ANALYST = "analyst"


ROLE_LIST_SQL = "ARRAY[{}]::varchar[]".format(", ".join(f"'{role}'" for role in Role))


class Timestamps:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Organization(Timestamps, Base):
    """A customer. Its website stays empty until onboarding is confirmed."""

    __tablename__ = "organizations"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200))
    website_url: Mapped[str | None] = mapped_column(Text)
    own_subreddit: Mapped[str | None] = mapped_column(String(21))
    # A plan in usage/plans.toml. Empty means the default one.
    plan: Mapped[str | None] = mapped_column(String(40))
    helper_extension: Mapped[bool] = mapped_column(default=False, server_default=false())


class User(Timestamps, SQLAlchemyBaseUserTableUUID, Base):
    """Someone who logs in. The library supplies the email and password columns.

    Not owned by one organization: a person can belong to several.
    """

    __tablename__ = "users"

    @validates("email")
    def lower_case_email(self, _name: str, email: str) -> str:
        return email.lower()


class Person(Base):
    """What a session limited to one organization may read of a user. Never add a secret here."""

    __table__ = User.__table__
    __mapper_args__ = {"include_properties": ["id", "email", "is_active"]}

    if TYPE_CHECKING:
        id: Mapped[uuid.UUID]
        email: Mapped[str]
        is_active: Mapped[bool]


class SessionToken(Base):
    """One signed-in browser. Belongs to a person, not to an organization."""

    __tablename__ = "session_tokens"

    # The login library expects the name "token", but this is only the token's hash.
    token: Mapped[str] = mapped_column("token_hash", String(64), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class OrganizationMember(OrganizationOwned, Timestamps, Base):
    """A user's place in one organization, with one or more roles."""

    __tablename__ = "organization_members"
    __table_args__ = (
        UniqueConstraint("organization_id", "user_id"),
        CheckConstraint(f"cardinality(roles) > 0 AND roles <@ {ROLE_LIST_SQL}", name="valid_roles"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    roles: Mapped[list[str]] = mapped_column(ARRAY(String(20)))


class Poster(OrganizationOwned, Timestamps, Base):
    """An employee who posts approved replies from their own Reddit account.

    Rows are never deleted while the organization exists, so records of past replies can
    refer to them. posters/service.py decides who may post as one.
    """

    __tablename__ = "posters"
    __table_args__ = (
        UniqueConstraint("organization_id", "user_id"),
        # For composite foreign keys from tables that refer to a poster.
        UniqueConstraint("organization_id", "id"),
        CheckConstraint("user_id IS NULL OR disclosure IS NOT NULL", name="disclosure_required"),
        CheckConstraint(
            "(account_entered_on IS NULL) = (account_age_days IS NULL AND account_karma IS NULL)",
            name="account_facts_dated",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # The one person who may post as this. It stays when they leave the organization, so
    # nobody else can take over their account. Empty once their login is deleted.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    name: Mapped[str] = mapped_column(String(200))
    job_title: Mapped[str | None] = mapped_column(String(100))
    reddit_username: Mapped[str] = mapped_column(String(20))
    disclosure: Mapped[str | None] = mapped_column(Text)
    # Typed in by the person on the given date. We cannot check them.
    account_age_days: Mapped[int | None]
    account_karma: Mapped[int | None]
    account_entered_on: Mapped[date | None]
    active: Mapped[bool] = mapped_column(default=True, server_default=true())


# Reddit usernames ignore upper and lower case.
Index(
    "uq_posters_organization_id_reddit_username",
    Poster.organization_id,
    func.lower(Poster.reddit_username),
    unique=True,
)
