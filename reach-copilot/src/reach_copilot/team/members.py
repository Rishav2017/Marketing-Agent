"""Listing, changing and removing members, and leaving."""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import Query
from pydantic import BaseModel
from sqlalchemy import Select, delete, func, select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import (
    Action,
    MemberLeft,
    MemberRemoved,
    MemberRolesChanged,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.models import OrganizationMember, Role, User
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.team.models import Invitation
from reach_copilot.team.rules import RoleList, check_owner_rule, lock_and_recheck

router = organization_router("", tags=["team"])

PageSize = Annotated[int, Query(ge=1, le=100)]
PageStart = Annotated[int, Query(ge=0, le=1_000_000)]


class MemberView(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    # The email address, until people can enter a name.
    name: str
    roles: list[Role]
    joined_at: datetime


class MemberPage(BaseModel):
    items: list[MemberView]
    total: int


class RoleChange(BaseModel):
    roles: RoleList


def members_with_email() -> Select[tuple[OrganizationMember, str]]:
    same_user = User.id == OrganizationMember.user_id
    # The login library's types do not know that User.email is a column.
    return select(OrganizationMember, User.email).join(User, same_user)  # type: ignore


def member_view(member: OrganizationMember, email: str) -> MemberView:
    return MemberView(
        id=member.id,
        user_id=member.user_id,
        name=email,
        roles=[Role(role) for role in member.roles],
        joined_at=member.created_at,
    )


@router.get("/members")
def list_members(
    access: Annotated[Access, allow(Permission.VIEW_ORGANIZATION)],
    limit: PageSize = 50,
    offset: PageStart = 0,
) -> MemberPage:
    rows = access.session.execute(
        members_with_email().order_by(User.email).limit(limit).offset(offset)
    )
    return MemberPage(
        items=[member_view(member, email) for member, email in rows],
        total=access.session.scalar(select(func.count()).select_from(OrganizationMember)) or 0,
    )


@router.patch("/members/{member_id}")
def change_roles(
    member_id: uuid.UUID,
    body: RoleChange,
    access: Annotated[Access, allow(Permission.MANAGE_TEAM)],
) -> MemberView:
    session = access.session
    actor = lock_and_recheck(access, Permission.MANAGE_TEAM)
    member, email = get_member(session, member_id)
    check_owner_rule(actor, member.roles, body.roles)
    if Role.OWNER not in body.roles:
        keep_an_owner(session, member)
    old_roles = [Role(role) for role in member.roles]
    member.roles = list(body.roles)
    delete_invitations_beyond(session, member)
    view = member_view(member, email)
    if old_roles != view.roles:
        record(
            access,
            Action.MEMBER_ROLES_CHANGED,
            Target(TargetType.USER, member.user_id),
            MemberRolesChanged(email=email, old_roles=old_roles, new_roles=view.roles),
        )
    session.commit()
    return view


@router.delete("/members/{member_id}", status_code=204)
def remove_member(
    member_id: uuid.UUID, access: Annotated[Access, allow(Permission.MANAGE_TEAM)]
) -> None:
    actor = lock_and_recheck(access, Permission.MANAGE_TEAM)
    member, email = get_member(access.session, member_id)
    check_owner_rule(actor, member.roles)
    keep_an_owner(access.session, member)
    access.session.delete(member)
    record(
        access,
        Action.MEMBER_REMOVED,
        Target(TargetType.USER, member.user_id),
        MemberRemoved(email=email, roles=[Role(role) for role in member.roles]),
    )
    access.session.commit()


@router.post("/leave", status_code=204)
def leave(access: Annotated[Access, allow(Permission.VIEW_ORGANIZATION)]) -> None:
    member = lock_and_recheck(access, Permission.VIEW_ORGANIZATION)
    keep_an_owner(access.session, member)
    access.session.delete(member)
    record(
        access,
        Action.MEMBER_LEFT,
        Target(TargetType.USER, member.user_id),
        MemberLeft(roles=[Role(role) for role in member.roles]),
    )
    access.session.commit()


def get_member(session: Session, member_id: uuid.UUID) -> tuple[OrganizationMember, str]:
    row = session.execute(
        members_with_email()
        .where(OrganizationMember.id == member_id)
        .execution_options(populate_existing=True)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "member_not_found", "Member not found")
    return row[0], row[1]


def keep_an_owner(session: Session, member: OrganizationMember) -> None:
    """Refuse if this member is the only owner. Needs the team lock."""
    if Role.OWNER not in member.roles:
        return
    another_owner = session.scalar(
        select(OrganizationMember.id)
        .where(OrganizationMember.id != member.id, OrganizationMember.roles.contains([Role.OWNER]))
        .limit(1)
    )
    if another_owner is None:
        raise ApiError(409, "last_owner", "Make someone else an owner first")


def delete_invitations_beyond(session: Session, member: OrganizationMember) -> None:
    """Withdraw open invitations that the member's new roles would not let them send."""
    if Role.OWNER in member.roles:
        return
    withdraw = delete(Invitation).where(
        Invitation.invited_by == member.user_id, Invitation.accepted_at.is_(None)
    )
    if Permission.MANAGE_TEAM in permissions_for(Role(role) for role in member.roles):
        withdraw = withdraw.where(Invitation.roles.contains([Role.OWNER]))
    session.execute(withdraw)
