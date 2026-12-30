"""One request with everything on the overview that is about right now.

It calls no AI and no search. The number of queries does not depend on how much data there is.
"""

import enum
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated

import structlog
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select

from reach_copilot.audit.models import AuditLog
from reach_copilot.audit.router import AuditEntry
from reach_copilot.monitoring import report_error
from reach_copilot.notifications.models import Notification
from reach_copilot.notifications.router import NotificationView, own
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.overview.attention import CHECKS, Group
from reach_copilot.overview.setup import Setup, read_setup
from reach_copilot.replies.approval_models import ReplyApproval, RequestStatus
from reach_copilot.replies.models import ReplyProject
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.scoring.assessment import IntentType
from reach_copilot.scoring.models import ThreadScore
from reach_copilot.threads.models import Thread, ThreadStatus

log = structlog.get_logger(__name__)

router = organization_router("/overview", tags=["overview"])

OPPORTUNITIES_SHOWN = 5
ACTIVITY_SHOWN = 6
NEW_FOR = timedelta(days=30)


class Part(enum.StrEnum):
    SETUP = "setup"
    ATTENTION = "attention"
    PENDING_APPROVALS = "pending_approvals"
    HAS_THREADS = "has_threads"
    OPPORTUNITIES = "opportunities"
    ACTIVITY = "activity"


class OpportunityView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str | None
    community: str | None
    posted_at: datetime | None
    first_seen_at: datetime
    google_position: int | None
    score_total: int
    intent_type: IntentType
    # One sentence written by the AI.
    # None once the pasted text it was drawn from is deleted.
    reason: str | None


class Opportunities(BaseModel):
    # At most 5, the highest score first.
    items: list[OpportunityView]
    total: int


class Overview(BaseModel):
    """A part is null when the person's role may not see it, or when it is listed in `failed`."""

    setup: Setup | None
    # Empty when nothing waits. Whatever could be checked is here, also if another check failed.
    attention: list[Group]
    # Of the whole organization, whoever may approve them.
    pending_approvals: int | None
    # False until the first thread was found. Until then there is nothing to count.
    has_threads: bool | None
    # Found in the past 30 days, not dismissed, and nobody has started a reply.
    opportunities: Opportunities | None
    # What people did, for those who may read the audit log. The others get what they were told.
    activity: list[AuditEntry] | None
    notifications: list[NotificationView] | None
    failed: list[Part]


@router.get("")
def read_overview(
    access: Annotated[Access, allow(Permission.VIEW_ORGANIZATION)],
) -> Overview:
    failed: list[Part] = []

    def attempt[Result](part: Part, read: Callable[[Access], Result]) -> Result | None:
        """One part that fails must not take the page down, nor the transaction of the others."""
        try:
            with access.session.begin_nested():
                return read(access)
        except Exception as error:
            log.exception("overview_part_failed", part=part.value)
            report_error(error, overview_part=part.value)
            if part not in failed:
                failed.append(part)
            return None

    can = access.permissions.__contains__
    attention = []
    for kind, (needs, check) in CHECKS.items():
        found = None if needs.isdisjoint(access.permissions) else attempt(Part.ATTENTION, check)
        if found and found[0]:
            attention.append(Group(kind=kind, total=found[0], items=found[1]))
    sees_audit_log = can(Permission.MANAGE_SETTINGS)
    return Overview(
        setup=attempt(Part.SETUP, read_setup),
        attention=attention,
        pending_approvals=attempt(Part.PENDING_APPROVALS, count_pending),
        has_threads=attempt(Part.HAS_THREADS, has_threads),
        opportunities=attempt(Part.OPPORTUNITIES, best_opportunities)
        if can(Permission.VIEW_WORK)
        else None,
        activity=attempt(Part.ACTIVITY, latest_entries) if sees_audit_log else None,
        notifications=None if sees_audit_log else attempt(Part.ACTIVITY, latest_notifications),
        failed=failed,
    )


def count_pending(access: Access) -> int:
    pending = ReplyApproval.status == RequestStatus.PENDING
    return access.session.scalar(select(func.count(ReplyApproval.id)).where(pending)) or 0


def has_threads(access: Access) -> bool:
    return access.session.scalar(select(Thread.id).limit(1)) is not None


def best_opportunities(access: Access) -> Opportunities:
    rows = access.session.execute(
        select(
            Thread.id,
            Thread.title,
            Thread.community,
            Thread.posted_at,
            Thread.first_seen_at,
            Thread.google_position,
            Thread.score_total,
            Thread.intent_type,
            ThreadScore.reason,
            func.count().over().label("total"),
        )
        .join(ThreadScore, ThreadScore.thread_id == Thread.id)
        .where(
            Thread.is_opportunity.is_(True),
            Thread.status != ThreadStatus.DISMISSED,
            Thread.first_seen_at >= datetime.now(UTC) - NEW_FOR,
            ~select(ReplyProject.id).where(ReplyProject.thread_id == Thread.id).exists(),
            ~select(PublishedReply.id).where(PublishedReply.thread_id == Thread.id).exists(),
        )
        .order_by(Thread.score_total.desc(), Thread.id)
        .limit(OPPORTUNITIES_SHOWN)
    ).all()
    return Opportunities(
        items=[OpportunityView.model_validate(row) for row in rows],
        total=rows[0].total if rows else 0,
    )


def latest_entries(access: Access) -> list[AuditEntry]:
    entries = access.session.scalars(
        select(AuditLog).order_by(AuditLog.number.desc()).limit(ACTIVITY_SHOWN)
    )
    return [AuditEntry.model_validate(entry) for entry in entries]


def latest_notifications(access: Access) -> list[NotificationView]:
    notifications = access.session.scalars(
        select(Notification)
        .where(own(access))
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(ACTIVITY_SHOWN)
    )
    return [NotificationView.model_validate(notification) for notification in notifications]
