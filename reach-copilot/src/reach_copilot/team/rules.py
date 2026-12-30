"""Rules shared by members and invitations.

Every change to a team first locks its organization, so changes happen one at a time. After
the lock, everything is read again: another request may have changed it while this one waited.
"""

import uuid
from collections.abc import Iterable
from typing import Annotated

from pydantic import AfterValidator, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.models import Organization, OrganizationMember, Role
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission, permissions_for


def without_repeats(roles: list[Role]) -> list[Role]:
    return [role for role in Role if role in roles]


RoleList = Annotated[list[Role], Field(min_length=1), AfterValidator(without_repeats)]


def lock_team(session: Session, organization_id: uuid.UUID) -> Organization | None:
    """Wait for other team changes to finish. The lock ends with the transaction."""
    return session.scalar(
        select(Organization)
        .where(Organization.id == organization_id)
        # The weaker lock, so other work that only refers to the organization can go on.
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )


def find_member(session: Session, user_id: uuid.UUID) -> OrganizationMember | None:
    return session.scalar(
        select(OrganizationMember)
        .where(OrganizationMember.user_id == user_id)
        .execution_options(populate_existing=True)
    )


def lock_and_recheck(access: Access, permission: Permission) -> OrganizationMember:
    """Lock the team and return the signed-in member, if they still have the permission."""
    lock_team(access.session, access.organization_id)
    actor = find_member(access.session, access.user.id)
    if actor is None:
        raise ApiError(404, "organization_not_found", "Organization not found")
    if permission not in permissions_for(Role(role) for role in actor.roles):
        raise ApiError(403, "not_allowed", "Your role does not allow this")
    return actor


def check_owner_rule(actor: OrganizationMember, *affected: Iterable[str]) -> None:
    """Only an owner may touch the owner role, or a member or invitation that has it.

    The other roles are jobs an admin hands out, including ones the admin does not hold.
    """
    if any(Role.OWNER in roles for roles in affected) and Role.OWNER not in actor.roles:
        raise ApiError(403, "owner_required", "Only an owner can do this")
