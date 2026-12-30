"""Writing to the audit log.

    access.session.delete(member)
    record(access, Action.MEMBER_REMOVED, Target(TargetType.USER, user.id), MemberRemoved(...))
    access.session.commit()

Call these before the commit that saves the change. Both are then saved, or neither is.
"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import DETAILS, Action, Details, Target
from reach_copilot.audit.models import AuditLog
from reach_copilot.models import Person, User
from reach_copilot.organizations.access import Access


def record(access: Access, action: Action, target: Target, details: Details) -> None:
    """Record what the signed-in member did."""
    record_as(access.user, access.session, access.organization_id, action, target, details)


def record_as(
    user: User | Person,
    session: Session | AsyncSession,
    organization_id: uuid.UUID,
    action: Action,
    target: Target,
    details: Details,
) -> None:
    """For someone who has no Access yet: creating an organization, accepting an invitation."""
    entry = new_entry(action, target, details)
    entry.organization_id = organization_id
    entry.actor_user_id = user.id
    entry.actor_email = user.email
    session.add(entry)


def record_by_system(session: Session, action: Action, target: Target, details: Details) -> None:
    """For organization jobs, where no person acted. The session decides the organization."""
    session.add(new_entry(action, target, details))


def new_entry(action: Action, target: Target, details: Details) -> AuditLog:
    if type(details) is not DETAILS[action]:
        raise TypeError(f"{action} needs {DETAILS[action].__name__} details")
    return AuditLog(
        action=action,
        target_type=target.type,
        target_id=target.id,
        details=details.model_dump(mode="json"),
    )
