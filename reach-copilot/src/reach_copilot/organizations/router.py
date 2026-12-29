"""Creating an organization, and seeing or renaming one you belong to.

`GET /api/v1/auth/me` lists a person's organizations. Switching means using another
organization's address, so there is nothing to store on the server.
"""

import uuid
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, StringConstraints

from reach_copilot.audit.actions import (
    Action,
    OrganizationCreated,
    OrganizationRenamed,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record, record_as
from reach_copilot.auth.dependencies import SignedInUser
from reach_copilot.models import Organization, OrganizationMember, Role
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.rate_limits import limit
from reach_copilot.tenancy import all_organizations_session

router = APIRouter(prefix="/api/v1/organizations", tags=["organizations"])
own_router = organization_router("", tags=["organizations"])

OrganizationName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00-\x1f\x7f]+$"
    ),
]


class NewOrganization(BaseModel):
    name: OrganizationName


class OrganizationChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: OrganizationName


class OrganizationView(BaseModel):
    id: uuid.UUID
    name: str
    website_url: str | None
    # What the signed-in person may do, so the app can hide what they cannot use.
    roles: list[Role]
    permissions: list[Permission]


def creator(user: SignedInUser) -> str:
    return str(user.id)


# Every organization gets a plan's allowance of paid work, also one made after deleting another.
creation_limit = limit("organizations", 5, per=timedelta(days=1), by=creator, when_down="refuse")


@router.post("", status_code=201, dependencies=[creation_limit])
def create_organization(
    body: NewOrganization, user: SignedInUser, request: Request
) -> OrganizationView:
    """The person who creates it becomes its owner."""
    roles = [Role.OWNER]
    with all_organizations_session(request.app.state.engine) as session:
        organization = Organization(name=body.name)
        session.add(organization)
        session.flush()
        session.add(
            OrganizationMember(organization_id=organization.id, user_id=user.id, roles=roles)
        )
        record_as(
            user,
            session,
            organization.id,
            Action.ORGANIZATION_CREATED,
            Target(TargetType.ORGANIZATION, organization.id),
            OrganizationCreated(name=organization.name),
        )
        session.commit()
        return OrganizationView(
            id=organization.id,
            name=organization.name,
            website_url=organization.website_url,
            roles=roles,
            permissions=sorted(permissions_for(roles)),
        )


@own_router.get("")
def get_organization(
    access: Annotated[Access, allow(Permission.VIEW_ORGANIZATION)],
) -> OrganizationView:
    return own_view(access, access.session.get_one(Organization, access.organization_id))


@own_router.patch("")
def rename_organization(
    body: OrganizationChanges, access: Annotated[Access, allow(Permission.MANAGE_SETTINGS)]
) -> OrganizationView:
    # Renames take turns, so each entry in the audit log has the right old name.
    organization = access.session.get_one(
        Organization, access.organization_id, with_for_update={"key_share": True}
    )
    old_name = organization.name
    if body.name != old_name:
        organization.name = body.name
        record(
            access,
            Action.ORGANIZATION_RENAMED,
            Target(TargetType.ORGANIZATION, organization.id),
            OrganizationRenamed(old_name=old_name, new_name=body.name),
        )
    view = own_view(access, organization)
    access.session.commit()
    return view


def own_view(access: Access, organization: Organization) -> OrganizationView:
    return OrganizationView(
        id=organization.id,
        name=organization.name,
        website_url=organization.website_url,
        roles=list(access.roles),
        permissions=sorted(access.permissions),
    )
