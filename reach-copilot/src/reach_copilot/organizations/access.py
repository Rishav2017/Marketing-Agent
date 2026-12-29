"""How endpoints reach an organization's data.

    router = organization_router("/keywords", tags=["discovery"])

    @router.post("")
    def add_keyword(body: NewKeyword, access: Annotated[Access, allow(Permission.X)]) -> ...:
        access.session.add(...)
        access.session.commit()

The organization is part of the address, so two browser tabs can show two organizations.
Every endpoint under it must use `allow`; a test checks that.
"""

import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import timedelta
from enum import Enum
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.datastructures import State

from reach_copilot.auth.dependencies import SignedInUser, check_signed_in_again
from reach_copilot.errors import ApiError
from reach_copilot.models import OrganizationMember, Role, User
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.rate_limits import limit
from reach_copilot.tenancy import organization_session
from reach_copilot.usage.activity import note_active

ORGANIZATION_PATH = "/api/v1/organizations/{organization_id}"


@dataclass(frozen=True)
class Access:
    """A member's way into one organization. The session cannot reach any other."""

    organization_id: uuid.UUID
    user: User
    roles: tuple[Role, ...]
    permissions: frozenset[Permission]
    session: Session


def get_access(
    organization_id: uuid.UUID, user: SignedInUser, request: Request
) -> Iterator[Access]:
    with organization_session(request.app.state.engine, organization_id) as session:
        access = load_access(session, organization_id, user)
        note_active(request.app.state.engine, organization_id, user.id)
        yield access


def load_access(session: Session, organization_id: uuid.UUID, user: User) -> Access:
    member = session.scalar(select(OrganizationMember).where(OrganizationMember.user_id == user.id))
    if member is None:
        # The same answer as for one that does not exist, so outsiders learn nothing.
        raise ApiError(404, "organization_not_found", "Organization not found")
    roles = tuple(Role(role) for role in member.roles)
    return Access(organization_id, user, roles, permissions_for(roles), session)


class PermissionCheck:
    def __init__(self, permissions: frozenset[Permission]) -> None:
        self.permissions = permissions

    def __call__(self, access: "Access" = Depends(get_access)) -> Access:  # noqa: B008
        if self.permissions.isdisjoint(access.permissions):
            raise ApiError(403, "not_allowed", "Your role does not allow this")
        return access


def allow(permission: Permission, *or_any_of: Permission) -> Any:
    """Use as `access: Annotated[Access, allow(Permission.X)]`. Any one permission is enough."""
    check: Callable[..., Access] = PermissionCheck(frozenset({permission, *or_any_of}))
    return Depends(check)


async def check_access_again(
    state: State, token: str | None, organization_id: uuid.UUID, permission: Permission
) -> None:
    """For a response that stays open. Raises ApiError once the person has lost access."""
    user = await check_signed_in_again(state, token)

    def check_member() -> None:
        with organization_session(state.engine, organization_id) as session:
            PermissionCheck(frozenset({permission}))(load_access(session, organization_id, user))

    await run_in_threadpool(check_member)


def organization_router(prefix: str, *, tags: list[str | Enum]) -> APIRouter:
    return APIRouter(prefix=f"{ORGANIZATION_PATH}{prefix}", tags=tags)


def paid_limit(name: str, count: int, permission: Permission, *or_any_of: Permission) -> Any:
    """At most `count` an hour for each organization. For requests that cost us money or much work.

    Give the endpoint's own permissions, so nobody else can use up the limit.
    """

    def organization(access: Annotated[Access, allow(permission, *or_any_of)]) -> str:
        return str(access.organization_id)

    return limit(name, count, per=timedelta(hours=1), by=organization, when_down="refuse")
