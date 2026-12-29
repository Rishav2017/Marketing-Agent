"""Creating notifications.

    draft.state = State.PENDING_APPROVAL
    notify(
        session,
        Kind.APPROVAL_PENDING,
        Permission.APPROVE_DRAFTS,
        ApprovalPending(thread_id=thread.id, draft_id=draft.id),
        dedupe_key=str(draft.id),
    )
    session.commit()

Call it before the commit that saves the change. Both are then saved, or neither is. Emails
are sent afterwards by jobs.py, so callers do nothing about them.
"""

import uuid
from collections.abc import Collection
from datetime import UTC, datetime

from sqlalchemy import and_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from reach_copilot.models import OrganizationMember
from reach_copilot.notifications.kinds import KINDS, Delivery, Kind, Payload
from reach_copilot.notifications.models import Notification, NotificationPreference
from reach_copilot.organizations.permissions import ROLE_PERMISSIONS, Permission
from reach_copilot.tenancy import ORGANIZATION, OrganizationScopeError

MAX_KEY_LENGTH = 200


def notify(
    session: Session,
    kind: Kind,
    recipients: Permission | Collection[uuid.UUID],
    payload: Payload,
    dedupe_key: str,
) -> None:
    """Tell everyone with a permission, or the members with these user IDs.

    People who left, may not see this kind, or turned it off are skipped. The dedupe key names
    the event, such as a scan's ID. Repeating a call with the same kind and key adds nothing
    for anyone already told, until the cleanup job removes the first notification.
    """
    organization_id = session.info.get(ORGANIZATION)
    if organization_id is None:
        raise OrganizationScopeError("Open this session with organization_session()")
    rules = KINDS[kind]
    if type(payload) is not rules.payload:
        raise TypeError(f"{kind} needs a {rules.payload.__name__} payload")
    if not 0 < len(dedupe_key) <= MAX_KEY_LENGTH:
        raise ValueError(f"The dedupe key must have 1 to {MAX_KEY_LENGTH} characters")

    members = (
        select(OrganizationMember.user_id, NotificationPreference.delivery)
        .outerjoin(
            NotificationPreference,
            and_(
                NotificationPreference.user_id == OrganizationMember.user_id,
                NotificationPreference.kind == kind,
            ),
        )
        .where(OrganizationMember.roles.overlap(roles_with(rules.needs)))
        .order_by(OrganizationMember.user_id)
        # Someone being removed right now is skipped, instead of failing the caller's work.
        .with_for_update(of=OrganizationMember, read=True, key_share=True)
    )
    if isinstance(recipients, Permission):
        members = members.where(OrganizationMember.roles.overlap(roles_with(recipients)))
    else:
        members = members.where(OrganizationMember.user_id.in_(recipients))

    now = datetime.now(UTC)
    rows = [
        {
            "id": uuid.uuid4(),
            "organization_id": organization_id,
            "user_id": user_id,
            "kind": kind,
            "payload": payload.model_dump(mode="json"),
            "dedupe_key": dedupe_key,
            "email_due_at": now if delivery == Delivery.IN_APP_AND_EMAIL else None,
        }
        for user_id, chosen in session.execute(members)
        if (delivery := chosen or rules.default) != Delivery.OFF
    ]
    if rows:
        # The table form, because only it can skip duplicates. Postgres checks the organization.
        session.execute(insert(Notification.__table__).on_conflict_do_nothing(), rows)  # type: ignore[arg-type]


def roles_with(permission: Permission) -> list[str]:
    return [role for role, held in ROLE_PERMISSIONS.items() if permission in held]
