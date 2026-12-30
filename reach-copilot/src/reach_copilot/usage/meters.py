"""What a plan limits, and how each of those is counted."""

import enum
from collections.abc import Callable
from datetime import datetime

from sqlalchemy import ColumnElement, and_, func, select
from sqlalchemy.orm import Session

from reach_copilot.models import OrganizationMember
from reach_copilot.providers.llm import Purpose
from reach_copilot.team.models import Invitation
from reach_copilot.usage.models import Operation, UsageRecord


class Meter(enum.StrEnum):
    """The names used in plans.toml."""

    MEMBERS = "members"
    # Google searches, counted like the budget in providers/metered_search.py.
    SEARCHES = "searches"
    # Everything asked of the AI except drafting.
    AI_ANALYSES = "ai_analyses"
    # Every time the AI writes a draft, also a rewrite of an earlier one.
    DRAFTS = "drafts"
    VISIBILITY_CHECKS = "visibility_checks"
    KNOWLEDGE_BYTES = "knowledge_bytes"


LABELS = {
    Meter.MEMBERS: "Team members",
    Meter.SEARCHES: "Google searches",
    Meter.AI_ANALYSES: "AI analyses",
    Meter.DRAFTS: "Drafts",
    Meter.VISIBILITY_CHECKS: "AI visibility checks",
    Meter.KNOWLEDGE_BYTES: "Knowledge base storage",
}

# Counted each month from the usage records. Failed AI work costs us money, but does not use
# up what the customer paid for. Failed searches do count, as they do in the search budget.
MONTHLY: dict[Meter, ColumnElement[bool]] = {
    Meter.SEARCHES: UsageRecord.operation == Operation.SEARCH,
    Meter.AI_ANALYSES: and_(
        UsageRecord.operation == Operation.AI,
        UsageRecord.purpose != Purpose.DRAFTING,
        UsageRecord.succeeded,
    ),
    Meter.DRAFTS: and_(
        UsageRecord.operation == Operation.AI,
        UsageRecord.purpose == Purpose.DRAFTING,
        UsageRecord.succeeded,
    ),
    Meter.VISIBILITY_CHECKS: and_(
        UsageRecord.operation == Operation.VISIBILITY_CHECK, UsageRecord.succeeded
    ),
}

# What there is right now, whatever the month. Each one is counted by its own area.
STANDING: dict[Meter, Callable[[Session], int]] = {}


def standing(meter: Meter) -> Callable[[Callable[[Session], int]], Callable[[Session], int]]:
    """Marks the function that counts a meter: `@standing(Meter.KNOWLEDGE_BYTES)`."""

    def register(count: Callable[[Session], int]) -> Callable[[Session], int]:
        STANDING[meter] = count
        return count

    return register


@standing(Meter.MEMBERS)
def count_members(session: Session) -> int:
    """Open invitations count too, so that accepting one never fails."""
    members = select(func.count(OrganizationMember.id)).scalar_subquery()
    invited = (
        select(func.count(Invitation.id))
        .where(Invitation.accepted_at.is_(None), Invitation.expires_at > func.now())
        .scalar_subquery()
    )
    return session.scalar(select(members + invited)) or 0


def count_records(session: Session, meter: Meter, since: datetime) -> int:
    counted = select(func.coalesce(func.sum(UsageRecord.quantity), 0))
    return session.scalar(counted.where(UsageRecord.created_at >= since, MONTHLY[meter])) or 0


def count_all_records(session: Session, since: datetime) -> dict[Meter, int]:
    """Every monthly meter, with one query."""
    totals = {
        meter: func.coalesce(func.sum(UsageRecord.quantity).filter(counted), 0)
        for meter, counted in MONTHLY.items()
    }
    row = session.execute(select(*totals.values()).where(UsageRecord.created_at >= since)).one()
    return dict(zip(totals, row, strict=True))
