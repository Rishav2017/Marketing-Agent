"""The table of visits and leads, and what counts as evidence for them."""

import enum
import uuid
from datetime import date

from sqlalchemy import CheckConstraint, ForeignKeyConstraint, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from reach_copilot.db import Base
from reach_copilot.models import Timestamps
from reach_copilot.tenancy import OrganizationOwned

MAX_AMOUNT = 1_000_000


class Metric(enum.StrEnum):
    VISITS = "visits"
    LEADS = "leads"


class Source(enum.StrEnum):
    BY_HAND = "by_hand"
    IMPORT = "import"
    # An imported line that names the reply by the campaign tag of its link.
    TAGGED_LINK = "tagged_link"


class Evidence(enum.StrEnum):
    """How the person who recorded a number knows it."""

    # Their own analytics counted it under the campaign tag of the reply's link.
    TAGGED_LINK = "tagged_link"
    # Their analytics counted visits from the platform, without saying from which reply.
    REFERRER = "referrer"
    # The lead said that this reply brought them.
    TOLD_US = "told_us"
    # Counted in their own records, with no known reply.
    OWN_RECORDS = "own_records"
    ESTIMATE = "estimate"


class Label(enum.StrEnum):
    MEASURED = "measured"
    ATTRIBUTED = "attributed"
    ESTIMATED = "estimated"


# What each kind of number may rest on, and the label that follows. People choose the evidence,
# never the label. An estimate is no evidence that a lead came from a reply.
VISITS_OF_REPLY = {
    Evidence.TAGGED_LINK: Label.MEASURED,
    Evidence.REFERRER: Label.ATTRIBUTED,
    Evidence.ESTIMATE: Label.ESTIMATED,
}
LEADS_OF_REPLY = {
    Evidence.TAGGED_LINK: Label.MEASURED,
    Evidence.TOLD_US: Label.ATTRIBUTED,
}
UNCREDITED_LEADS = {
    Evidence.OWN_RECORDS: Label.MEASURED,
    Evidence.ESTIMATE: Label.ESTIMATED,
}


def allowed_evidence(metric: Metric, *, credited: bool) -> dict[Evidence, Label]:
    """Empty for visits without a reply, which are not recorded."""
    if metric is Metric.VISITS:
        return VISITS_OF_REPLY if credited else {}
    return LEADS_OF_REPLY if credited else UNCREDITED_LEADS


class ReplyResult(OrganizationOwned, Timestamps, Base):
    """One number: the visits or leads of one day, resting on one kind of evidence.

    There is one row for each combination, so that importing a file again adds nothing.
    """

    __tablename__ = "reply_results"
    __table_args__ = (
        UniqueConstraint(
            "organization_id",
            "metric",
            "published_reply_id",
            "happened_on",
            "evidence",
            name="uq_reply_results_one_number_a_day",
            postgresql_nulls_not_distinct=True,
        ),
        ForeignKeyConstraint(
            ["organization_id", "published_reply_id"],
            ["published_replies.organization_id", "published_replies.id"],
            ondelete="CASCADE",
        ),
        CheckConstraint(f"amount BETWEEN 1 AND {MAX_AMOUNT}", name="valid_amount"),
        CheckConstraint(
            "source IN ('by_hand', 'import')"
            " OR (source = 'tagged_link' AND evidence = 'tagged_link')",
            name="valid_source",
        ),
        CheckConstraint(
            "CASE WHEN metric = 'visits' AND published_reply_id IS NOT NULL"
            " THEN evidence IN ('tagged_link', 'referrer', 'estimate')"
            " WHEN metric = 'leads' AND published_reply_id IS NOT NULL"
            " THEN evidence IN ('tagged_link', 'told_us')"
            " WHEN metric = 'leads' THEN evidence IN ('own_records', 'estimate')"
            " ELSE false END",
            name="valid_evidence",
        ),
        Index("ix_reply_results_reply", "organization_id", "published_reply_id", "happened_on"),
        Index("ix_reply_results_day", "organization_id", "happened_on"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    metric: Mapped[str] = mapped_column(String(20))
    # Empty for leads that nobody can credit to a reply.
    published_reply_id: Mapped[uuid.UUID | None]
    happened_on: Mapped[date]
    amount: Mapped[int]
    source: Mapped[str] = mapped_column(String(20))
    evidence: Mapped[str] = mapped_column(String(20))

    @property
    def label(self) -> Label:
        credited = self.published_reply_id is not None
        return allowed_evidence(Metric(self.metric), credited=credited)[Evidence(self.evidence)]
