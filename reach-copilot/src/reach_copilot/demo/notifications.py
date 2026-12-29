"""Notifications for the demo people. None of them is sent by email."""

from sqlalchemy import select, update

from reach_copilot.demo.base import Demo, demo_id
from reach_copilot.models import Role
from reach_copilot.notifications.kinds import (
    Kind,
    OpportunitiesFound,
    UsageLimit,
    VisibilityReportReady,
)
from reach_copilot.notifications.models import Notification
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.permissions import Permission
from reach_copilot.visibility.models import VisibilityRun


def add(demo: Demo) -> None:
    session = demo.session
    notify(
        session,
        Kind.OPPORTUNITIES_FOUND,
        Permission.VIEW_WORK,
        OpportunitiesFound(count=5),
        dedupe_key="demo",
    )
    run_id = session.scalars(
        select(VisibilityRun.id).order_by(VisibilityRun.week.desc()).limit(1)
    ).one()
    notify(
        session,
        Kind.VISIBILITY_REPORT_READY,
        Permission.VIEW_ANALYTICS,
        VisibilityReportReady(run_id=run_id),
        dedupe_key="demo",
    )
    notify(
        session,
        Kind.USAGE_LIMIT,
        Permission.MANAGE_LIMITS,
        UsageLimit(limit="Google searches this month (demo)", percent_used=80),
        dedupe_key="demo",
    )
    session.execute(update(Notification).values(email_due_at=None))
    session.execute(
        update(Notification)
        .where(
            Notification.user_id == demo_id(Role.OWNER),
            Notification.kind == Kind.OPPORTUNITIES_FOUND,
        )
        .values(read_at=demo.now)
    )
