"""Tables of the own-subreddit app."""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    String,
    Text,
    UniqueConstraint,
    false,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, validates

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.profile.text import make_key
from reach_copilot.tenancy import OrganizationOwned

MAX_QUESTION_LENGTH = 300
MAX_ANSWER_LENGTH = 2000


class SubredditApp(OrganizationOwned, Timestamps, Base):
    """One organization's settings. Without a row the module is off."""

    __tablename__ = "subreddit_apps"
    __table_args__ = (
        UniqueConstraint("organization_id"),
        # Someone confirmed that the organization moderates it, or it is not on.
        CheckConstraint(
            "NOT enabled OR (subreddit IS NOT NULL AND confirmed_at IS NOT NULL)",
            name="confirmed_before_use",
        ),
        CheckConstraint("(exported_at IS NULL) = (exported_hash IS NULL)", name="complete_export"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    enabled: Mapped[bool] = mapped_column(default=False, server_default=false())
    subreddit: Mapped[str | None] = mapped_column(String(21))
    # When a person last stated that the organization moderates this subreddit.
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The last answers given out for the app. The hash shows whether they changed since.
    exported_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    exported_hash: Mapped[str | None] = mapped_column(String(64))


class SubredditFaq(OrganizationOwned, Timestamps, Base):
    """A question and the answer the app may post, word for word, once it is approved.

    Set `question`; `key` follows from it.
    """

    __tablename__ = "subreddit_faqs"
    __table_args__ = (UniqueConstraint("organization_id", "key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    question: Mapped[str] = mapped_column(String(MAX_QUESTION_LENGTH))
    key: Mapped[str] = mapped_column(Text)
    # Other ways to ask the same thing.
    phrasings: Mapped[list[str]] = mapped_column(ARRAY(String(MAX_QUESTION_LENGTH)))
    answer: Mapped[str] = mapped_column(String(MAX_ANSWER_LENGTH))
    # Goes up with each change of the words, so nobody approves words they have not seen.
    version: Mapped[int]
    # Empty until a person approves this version. Any change empties it again.
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )

    @validates("question")
    def set_key(self, _name: str, question: str) -> str:
        self.key = make_key(question)
        return question
