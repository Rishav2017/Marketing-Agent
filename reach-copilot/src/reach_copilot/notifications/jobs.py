"""Sending notification emails, and removing old notifications.

A notification that wants an email carries `email_due_at`, saved with the change that caused
it, so a crash cannot lose it. Every five minutes a job looks for them.

An attempt clears `email_due_at` and commits before it sends. So two workers never send the
same email, and a worker that dies while sending leaves it unsent: the notification itself is
still in the app. The one way to get an email twice is a sender that reports a failure
although the email went out, because failures are tried again.
"""

import uuid
from datetime import UTC, datetime, timedelta

import structlog
from sqlalchemy import ColumnElement, and_, delete, select, update
from sqlalchemy.orm import Session

from reach_copilot.email import EmailMessage, Mailer
from reach_copilot.jobs.job import JobContext, system_job
from reach_copilot.models import Organization, OrganizationMember, Person, Role
from reach_copilot.monitoring import report_error
from reach_copilot.notifications.kinds import KINDS, Delivery, Kind, kinds_for
from reach_copilot.notifications.models import Notification, NotificationPreference
from reach_copilot.organizations.permissions import permissions_for
from reach_copilot.tenancy import all_organizations_session, organization_session

log = structlog.get_logger(__name__)

KEEP_NOTIFICATIONS = timedelta(days=90)
# Older news is not worth an email any more, for example after a long outage.
EMAIL_WITHIN = timedelta(days=1)
# The waits after each failed attempt. One more failure ends it.
RETRY_AFTER = [timedelta(minutes=minutes) for minutes in (5, 20, 60, 240)]
EMAILS_PER_RUN = 100


@system_job()
def send_notification_emails(context: JobContext, period: str) -> None:
    if context.mailer is None:
        log.warning("email_unavailable")
        return
    with all_organizations_session(context.engine) as session:
        organization_ids = session.scalars(
            select(Notification.organization_id).where(email_is_due()).distinct()
        ).all()
    for organization_id in organization_ids:
        email_organization_members.send(context.broker, str(organization_id))


@system_job()
def email_organization_members(context: JobContext, organization_id: str) -> None:
    """A system job only because it needs the mailer. Its session is still limited."""
    if context.mailer is None:
        return
    with organization_session(context.engine, uuid.UUID(organization_id)) as session:
        for _ in range(EMAILS_PER_RUN):
            if not send_next(session, context.mailer):
                return


@system_job()
def delete_old_notifications(context: JobContext, period: str) -> None:
    with all_organizations_session(context.engine) as session:
        cutoff = datetime.now(UTC) - KEEP_NOTIFICATIONS
        session.execute(delete(Notification).where(Notification.created_at < cutoff))
        session.commit()


def email_is_due() -> ColumnElement[bool]:
    now = datetime.now(UTC)
    return and_(
        Notification.email_due_at <= now,
        Notification.created_at > now - EMAIL_WITHIN,
        # Someone who already saw it in the app needs no email.
        Notification.read_at.is_(None),
    )


def send_next(session: Session, mailer: Mailer) -> bool:
    """Handle one due email. False when none is left."""
    row = session.execute(
        select(Notification, OrganizationMember, Person)
        .join(OrganizationMember, OrganizationMember.user_id == Notification.user_id)
        .join(Person, Person.id == Notification.user_id)
        .where(email_is_due())
        .order_by(Notification.email_due_at)
        .limit(1)
        .with_for_update(of=Notification, skip_locked=True)
        .execution_options(populate_existing=True)
    ).first()
    if row is None:
        return False
    notification, member, user = row
    notification_id, attempt = notification.id, notification.email_attempts + 1
    wanted = user.is_active and still_wanted(session, notification, member)
    message = write_email(session, notification, user.email, mailer) if wanted else None

    notification.email_due_at = None
    if message is not None:
        notification.email_attempts = attempt
    session.commit()
    if message is None:
        return True

    try:
        mailer.sender.send(message)
    except Exception as error:
        # Only the kind of error: its text could hold the address.
        log.warning(
            "notification_email_not_sent",
            notification_id=str(notification_id),
            attempt=attempt,
            error=type(error).__name__,
        )
        if attempt > len(RETRY_AFTER):
            report_error(error, job=email_organization_members.name)
            return True
        outcome = {"email_due_at": datetime.now(UTC) + RETRY_AFTER[attempt - 1]}
    else:
        outcome = {"emailed_at": datetime.now(UTC)}
    # By ID, because the row disappears if the member was removed in the meantime.
    session.execute(
        update(Notification).where(Notification.id == notification_id).values(**outcome)
    )
    session.commit()
    return True


def still_wanted(session: Session, notification: Notification, member: OrganizationMember) -> bool:
    """Roles and preferences can change between the event and the email."""
    if notification.kind not in kinds_for(permissions_for(Role(role) for role in member.roles)):
        return False
    chosen = session.scalar(
        select(NotificationPreference.delivery).where(
            NotificationPreference.user_id == notification.user_id,
            NotificationPreference.kind == notification.kind,
        )
    )
    return (chosen or KINDS[Kind(notification.kind)].default) == Delivery.IN_APP_AND_EMAIL


def write_email(
    session: Session, notification: Notification, address: str, mailer: Mailer
) -> EmailMessage:
    organization = session.get_one(Organization, notification.organization_id)
    subject = KINDS[Kind(notification.kind)].email_subject
    link = f"{mailer.web_url}/organizations/{organization.id}/notifications"
    return EmailMessage(
        to=address,
        subject=subject,
        body=(
            f"{subject}.\n"
            f"Organization: {organization.name}\n\n"
            f"See it in Reach Copilot:\n{link}\n\n"
            "You can choose there which emails you get."
        ),
    )
