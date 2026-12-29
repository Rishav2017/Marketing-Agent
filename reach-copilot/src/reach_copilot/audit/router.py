"""Reading the audit log."""

import uuid
from datetime import datetime
from typing import Annotated, Any

from fastapi import Query
from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import select

from reach_copilot.audit.actions import Action
from reach_copilot.audit.models import AuditLog
from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission

router = organization_router("/audit-log", tags=["audit log"])


class AuditEntry(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    created_at: datetime
    # Both empty when the system acted by itself.
    actor_user_id: uuid.UUID | None
    actor_email: str | None
    # Plain text, so entries from another version of the app can still be read.
    action: str
    target_type: str
    target_id: uuid.UUID
    details: dict[str, Any]


class AuditPage(BaseModel):
    entries: list[AuditEntry]
    # Send it back as `cursor` for the next, older page. Empty on the last page.
    next_cursor: uuid.UUID | None


@router.get("")
def list_audit_entries(
    access: Annotated[Access, allow(Permission.MANAGE_SETTINGS)],
    action: Action | None = None,
    actor_user_id: uuid.UUID | None = None,
    since: Annotated[AwareDatetime | None, Query(description="Included")] = None,
    until: Annotated[AwareDatetime | None, Query(description="Not included")] = None,
    cursor: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AuditPage:
    """Newest first."""
    query = select(AuditLog).order_by(AuditLog.number.desc())
    if action:
        query = query.where(AuditLog.action == action)
    if actor_user_id:
        query = query.where(AuditLog.actor_user_id == actor_user_id)
    if since:
        query = query.where(AuditLog.created_at >= since)
    if until:
        query = query.where(AuditLog.created_at < until)
    if cursor:
        # The cursor is the last entry already seen. Entries never change, so it stays valid.
        last = access.session.scalar(select(AuditLog).where(AuditLog.id == cursor))
        if last is None:
            raise ApiError(422, "invalid_cursor", "Start again from the first page")
        query = query.where(AuditLog.number < last.number)
    # One extra row tells whether there is another page.
    rows = access.session.scalars(query.limit(limit + 1)).all()
    entries = [AuditEntry.model_validate(row) for row in rows[:limit]]
    return AuditPage(entries=entries, next_cursor=entries[-1].id if len(rows) > limit else None)
