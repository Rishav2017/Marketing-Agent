"""Deleting an organization with everything it owns.

Every table of an organization refers to it with ON DELETE CASCADE, so Postgres deletes all of
its rows in one step, or none. What Redis holds goes right after, in a job.

What stays: people's sign-in accounts, which are their own and may belong to other
organizations; log lines, which name the organization only by its ID; and backups until they
are replaced.

Jobs that are working for the organization at that moment stop at their next write, which
Postgres refuses. See `ends_with_organization` in jobs/job.py.
"""

import uuid
from typing import Any

import structlog
from psycopg.errors import DeadlockDetected, LockNotAvailable
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from reach_copilot.email import EmailMessage
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import QUEUE, JobContext, organization_exists, system_job
from reach_copilot.models import Organization, OrganizationMember, User
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission
from reach_copilot.team.rules import lock_and_recheck

LOCK_TIMEOUT = "10s"

log = structlog.get_logger(__name__)


def delete_with_everything(access: Access, name: str) -> list[EmailMessage]:
    """Commits. Returns the emails that tell the members."""
    session = access.session
    try:
        # A job may be writing for the organization. Do not keep the person waiting for long.
        session.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
        lock_and_recheck(access, Permission.DELETE_ORGANIZATION)
        organization = session.get_one(Organization, access.organization_id, populate_existing=True)
        if name != organization.name:
            raise ApiError(409, "wrong_name", "This is not the organization's name")
        addresses = session.scalars(
            select(User.email)  # type: ignore[call-overload]
            .join(OrganizationMember, OrganizationMember.user_id == User.id)
            .order_by(User.email)
        ).all()
        session.delete(organization)
        session.commit()
    except OperationalError as error:
        session.rollback()
        if isinstance(error.orig, (LockNotAvailable, DeadlockDetected)):
            raise ApiError(
                409,
                "organization_busy",
                "Work for this organization is still finishing. Please try again in a minute.",
            ) from error
        raise
    leave_record(access.organization_id)
    return [farewell(address, name, access.user.email) for address in addresses]


def leave_record(organization_id: uuid.UUID) -> None:
    """The only record of a deletion: this log line, with its time. It holds nothing personal.

    A restored backup brings the organization back, so the log must be kept outside the
    database, for longer than backups. docs/deployment.md says how to use it.
    """
    log.info("organization_deleted", organization_id=str(organization_id))


def farewell(address: str, name: str, deleted_by: str) -> EmailMessage:
    return EmailMessage(
        to=address,
        subject="An organization was deleted from Reach Copilot",
        body=(
            f"{deleted_by} deleted this organization on Reach Copilot:\n{name}\n\n"
            "All of its data is deleted and cannot be brought back. Nobody can open it any"
            " more. It is gone from our backups within 30 days.\n\n"
            "Your own account still works. You can use it to join or create another"
            " organization."
        ),
    )


@system_job()
def forget_organization(context: JobContext, organization_id: str) -> None:
    """Removes what Redis holds under a deleted organization's ID.

    That is its search budget, and jobs that wait or failed. Without this they would expire
    within about two months. Rate limits and cached searches do not say whose they are; they
    end within a day.
    """
    if organization_exists(context.engine, uuid.UUID(organization_id)):
        log.error("organization_not_deleted", organization_id=organization_id)
        return
    broker: Any = context.broker
    redis, namespace = broker.client, broker.namespace
    for key in redis.scan_iter(match=f"reach:*{organization_id}*", count=1000):
        redis.delete(key)
    # Waiting, delayed and failed jobs. Dramatiq keeps the messages and their order apart.
    for queue in (QUEUE, f"{QUEUE}.DQ", f"{QUEUE}.XQ"):
        order = f"{namespace}:{queue}"
        for message_id, message in redis.hscan_iter(f"{order}.msgs", count=1000):
            if organization_id.encode() not in message:
                continue
            with redis.pipeline(transaction=True) as both:
                if queue.endswith(".XQ"):
                    both.zrem(order, message_id)
                else:
                    both.lrem(order, 0, message_id)
                both.hdel(f"{order}.msgs", message_id)
                both.execute()
