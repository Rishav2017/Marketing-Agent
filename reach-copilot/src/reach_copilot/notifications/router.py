"""A member's own notifications and preferences. Nobody sees another person's, not even owners."""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy import ColumnElement, and_, func, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert

from reach_copilot.errors import ApiError
from reach_copilot.notifications.kinds import KINDS, Delivery, Kind, kinds_for
from reach_copilot.notifications.models import Notification, NotificationPreference
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission

router = organization_router("/notifications", tags=["notifications"])

AnyMember = Annotated[Access, allow(Permission.VIEW_ORGANIZATION)]

# Counting stops here, so polling stays cheap however many there are.
MAX_COUNT = 100


class NotificationView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    kind: Kind
    # The fields of this kind's payload model in kinds.py.
    payload: dict[str, Any]
    created_at: datetime
    read_at: datetime | None


class NotificationPage(BaseModel):
    items: list[NotificationView]
    # Send it back as `cursor` for the next, older page. Empty on the last page.
    next_cursor: uuid.UUID | None


class UnreadCount(BaseModel):
    # 100 means 100 or more.
    unread: int


class PreferenceView(BaseModel):
    kind: Kind
    delivery: Delivery


class PreferenceList(BaseModel):
    items: list[PreferenceView]


class PreferenceChange(BaseModel):
    delivery: Delivery


def own(access: Access) -> ColumnElement[bool]:
    """The person's own notifications, of the kinds their roles still let them see."""
    return and_(
        Notification.user_id == access.user.id,
        Notification.kind.in_(kinds_for(access.permissions)),
    )


@router.get("")
def list_notifications(
    access: AnyMember,
    unread: Annotated[bool, Query(description="Only unread ones")] = False,
    cursor: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> NotificationPage:
    """Newest first."""
    query = (
        select(Notification)
        .where(own(access))
        .order_by(Notification.created_at.desc(), Notification.id.desc())
    )
    if unread:
        query = query.where(Notification.read_at.is_(None))
    if cursor:
        # The last one already seen. It still counts if it was read since then.
        last = access.session.scalar(
            select(Notification).where(own(access), Notification.id == cursor)
        )
        if last is None:
            raise ApiError(422, "invalid_cursor", "Start again from the first page")
        position = tuple_(Notification.created_at, Notification.id)
        query = query.where(position < (last.created_at, last.id))
    # One extra row tells whether there is another page.
    rows = access.session.scalars(query.limit(limit + 1)).all()
    items = [NotificationView.model_validate(row) for row in rows[:limit]]
    return NotificationPage(items=items, next_cursor=items[-1].id if len(rows) > limit else None)


@router.get("/unread-count")
def count_unread(access: AnyMember) -> UnreadCount:
    some = (
        select(Notification.id).where(own(access), Notification.read_at.is_(None)).limit(MAX_COUNT)
    )
    count = select(func.count()).select_from(some.subquery())
    return UnreadCount(unread=access.session.scalar(count) or 0)


@router.post("/{notification_id}/read", status_code=204)
def mark_read(notification_id: uuid.UUID, access: AnyMember) -> None:
    """Safe to repeat. The first time stays recorded."""
    found = access.session.scalar(
        update(Notification)
        .where(own(access), Notification.id == notification_id)
        .values(read_at=func.coalesce(Notification.read_at, datetime.now(UTC)))
        .returning(Notification.id)
    )
    if found is None:
        raise ApiError(404, "notification_not_found", "Notification not found")
    access.session.commit()


@router.post("/read-all", status_code=204)
def mark_all_read(access: AnyMember) -> None:
    access.session.execute(
        update(Notification)
        .where(own(access), Notification.read_at.is_(None))
        .values(read_at=datetime.now(UTC))
    )
    access.session.commit()


@router.get("/preferences")
def list_preferences(access: AnyMember) -> PreferenceList:
    """One entry for each kind the person's roles can receive."""
    rows = access.session.scalars(
        select(NotificationPreference).where(NotificationPreference.user_id == access.user.id)
    )
    chosen = {row.kind: Delivery(row.delivery) for row in rows}
    return PreferenceList(
        items=[
            PreferenceView(kind=kind, delivery=chosen.get(kind, KINDS[kind].default))
            for kind in kinds_for(access.permissions)
        ]
    )


@router.put("/preferences/{kind}")
def change_preference(kind: Kind, body: PreferenceChange, access: AnyMember) -> PreferenceView:
    """Applies to new notifications, and to emails that have not gone out yet."""
    if kind not in kinds_for(access.permissions):
        raise ApiError(403, "not_allowed", "Your role does not receive this kind")
    # The table form, because only it can replace a row. Postgres checks the organization.
    access.session.execute(
        insert(NotificationPreference.__table__)  # type: ignore[arg-type]
        .values(
            id=uuid.uuid4(),
            organization_id=access.organization_id,
            user_id=access.user.id,
            kind=kind,
            delivery=body.delivery,
        )
        .on_conflict_do_update(
            index_elements=["organization_id", "user_id", "kind"],
            set_={"delivery": body.delivery, "updated_at": func.now()},
        )
    )
    access.session.commit()
    return PreferenceView(kind=kind, delivery=body.delivery)
