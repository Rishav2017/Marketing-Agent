"""Reminds publishers to look at their replies again, 1 day and 7 days after posting them."""

from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.orm import Session

from reach_copilot.jobs.job import JobContext, organization_job, system_job
from reach_copilot.notifications.kinds import Kind, StatusReminder
from reach_copilot.notifications.notify import notify
from reach_copilot.replies.published_models import PublishedReply, PublishedStatus
from reach_copilot.tenancy import all_organizations_session

DAY = timedelta(days=1)
# If the scheduler was off for longer than this, the second reminder is dropped as outdated.
LAST_DAY = 14
# Nothing more is expected to happen to these.
GONE = (PublishedStatus.REMOVED, PublishedStatus.DELETED)


def due(now: datetime) -> ColumnElement[bool]:
    """Replies whose latest reminder day has come, and that nobody looked at since that day."""
    published, checked = PublishedReply.published_at, PublishedReply.status_checked_at

    def between(day: int, until: int) -> ColumnElement[bool]:
        return and_(
            published <= now - day * DAY,
            published > now - until * DAY,
            or_(checked.is_(None), checked < published + day * DAY),
        )

    return and_(PublishedReply.status.not_in(GONE), or_(between(1, 7), between(7, LAST_DAY)))


@system_job()
def start_status_reminders(context: JobContext, day: str) -> None:
    with all_organizations_session(context.engine) as session:
        organization_ids = session.scalars(
            select(PublishedReply.organization_id).where(due(datetime.now(UTC))).distinct()
        ).all()
    for organization_id in organization_ids:
        remind_publishers.send_once(context.broker, organization_id, day)


@organization_job()
def remind_publishers(session: Session) -> None:
    """Can run again: `notify` tells nobody twice about the same reply and day."""
    now = datetime.now(UTC)
    for reply in session.scalars(select(PublishedReply).where(due(now))):
        remind(session, reply, now)


def remind(session: Session, reply: PublishedReply, now: datetime) -> None:
    day: Literal[1, 7] = 7 if reply.published_at <= now - 7 * DAY else 1
    notify(
        session,
        Kind.STATUS_REMINDER,
        {reply.published_by_user_id},
        StatusReminder(published_reply_id=reply.id, day=day, community=reply.community),
        dedupe_key=f"{reply.id}:{day}",
    )
