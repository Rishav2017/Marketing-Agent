import uuid
from typing import Annotated

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import select

from reach_copilot.audit.models import AuditLog
from reach_copilot.models import Organization, OrganizationMember, Role
from reach_copilot.organizations.access import (
    ORGANIZATION_PATH,
    Access,
    PermissionCheck,
    allow,
    organization_router,
)
from reach_copilot.organizations.permissions import ROLE_PERMISSIONS, Permission, permissions_for

ORGANIZATIONS = "/api/v1/organizations"

# Written out again on purpose, so a slip in the real table is noticed.
EVERYONE = set(Role)
ADMINS = {Role.OWNER, Role.ADMIN}
RESEARCHERS = {Role.OWNER, Role.RESEARCHER}
REVIEWERS = {Role.OWNER, Role.REVIEWER}
WHO_MAY = {
    Permission.VIEW_ORGANIZATION: EVERYONE,
    Permission.VIEW_WORK: EVERYONE - {Role.ANALYST},
    Permission.VIEW_ANALYTICS: EVERYONE,
    Permission.EXPORT_ANALYTICS: ADMINS | {Role.ANALYST},
    Permission.MANAGE_DISCOVERY: RESEARCHERS,
    Permission.MANAGE_KNOWLEDGE: RESEARCHERS,
    Permission.PROPOSE_POLICIES: RESEARCHERS,
    Permission.APPROVE_POLICIES: ADMINS,
    Permission.EDIT_DRAFTS: REVIEWERS,
    Permission.APPROVE_DRAFTS: REVIEWERS,
    Permission.PUBLISH_REPLIES: {Role.OWNER, Role.PUBLISHER},
    Permission.MANAGE_SETTINGS: ADMINS,
    Permission.MANAGE_TEAM: ADMINS,
    Permission.MANAGE_INTEGRATIONS: ADMINS,
    Permission.MANAGE_LIMITS: ADMINS,
    Permission.MANAGE_BILLING: {Role.OWNER},
    Permission.EXPORT_ORGANIZATION: {Role.OWNER},
    Permission.DELETE_ORGANIZATION: {Role.OWNER},
}


@pytest.mark.parametrize("permission", Permission)
def test_each_permission_belongs_to_the_right_roles(permission):
    assert {role for role in Role if permission in ROLE_PERMISSIONS[role]} == WHO_MAY[permission]


def test_several_roles_add_up():
    both = permissions_for([Role.REVIEWER, Role.PUBLISHER])

    assert {Permission.APPROVE_DRAFTS, Permission.PUBLISH_REPLIES} <= both
    assert Permission.MANAGE_TEAM not in both


def all_routes(routes):
    """Every endpoint, including those inside included routers."""
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        elif inner := getattr(route, "original_router", None) or getattr(route, "router", None):
            yield from all_routes(inner.routes)


def permission_checks(dependant):
    for inner in dependant.dependencies:
        if isinstance(inner.call, PermissionCheck):
            yield inner.call
        yield from permission_checks(inner)


def test_every_organization_endpoint_checks_a_permission(app):
    routes = [route for route in all_routes(app.routes) if route.path.startswith(ORGANIZATION_PATH)]

    assert routes, "No organization endpoints were found, so nothing was checked"
    unchecked = [route.path for route in routes if not list(permission_checks(route.dependant))]
    assert unchecked == []


# Everything a person can reach without being in an organization. Read a new one with care.
OUTSIDE_ORGANIZATIONS = {
    "/health",
    "/ready",
    "/api/v1/auth/me",
    "/api/v1/auth/reset-password",
    "/api/v1/auth/reset-password/request",
    "/api/v1/auth/sign-in",
    "/api/v1/auth/sign-out",
    "/api/v1/auth/sign-up",
    "/api/v1/auth/verify-email",
    "/api/v1/auth/verify-email/request",
    "/api/v1/invitations/accept",
    "/api/v1/invitations/preview",
    "/api/v1/organizations",
}


def test_no_other_endpoint_is_open_without_an_organization(app):
    paths = {route.path for route in all_routes(app.routes)}

    assert {path for path in paths if not path.startswith(ORGANIZATION_PATH)} == (
        OUTSIDE_ORGANIZATIONS
    )


def test_a_member_sees_the_organization_and_their_permissions(client_for, organizations):
    first, _ = organizations
    client = client_for(first, Role.REVIEWER, Role.PUBLISHER)

    body = client.get(f"{ORGANIZATIONS}/{first.id}").json()

    assert body["name"] == "First"
    assert body["roles"] == ["reviewer", "publisher"]
    assert set(body["permissions"]) == permissions_for([Role.REVIEWER, Role.PUBLISHER])


def test_outsiders_cannot_tell_whether_an_organization_exists(client_for, organizations):
    first, second = organizations
    client = client_for(first, Role.OWNER)

    other = client.get(f"{ORGANIZATIONS}/{second.id}")
    missing = client.get(f"{ORGANIZATIONS}/{uuid.uuid4()}")

    assert other.status_code == missing.status_code == 404
    assert other.json()["error"]["message"] == missing.json()["error"]["message"]


def test_signing_in_is_required(app, client_for, organizations):
    client = client_for(organizations[0], Role.OWNER)
    client.cookies.clear()

    assert client.get(f"{ORGANIZATIONS}/{organizations[0].id}").status_code == 401
    assert client.post(ORGANIZATIONS, json={"name": "New"}).status_code == 401


def test_a_removed_member_loses_access_at_once(client_for, organizations, session):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    assert client.get(f"{ORGANIZATIONS}/{first.id}").status_code == 200

    session.delete(session.scalars(select(OrganizationMember)).one())
    session.commit()

    assert client.get(f"{ORGANIZATIONS}/{first.id}").status_code == 404


def test_a_person_can_create_and_switch_between_organizations(client_for, organizations):
    first, _ = organizations
    client = client_for(first, Role.ANALYST)

    created = client.post(ORGANIZATIONS, json={"name": "  Mine  "})
    assert created.status_code == 201
    assert created.json()["roles"] == ["owner"]

    listed = client.get("/api/v1/auth/me").json()["organizations"]
    assert [(item["name"], item["roles"]) for item in listed] == [
        ("First", ["analyst"]),
        ("Mine", ["owner"]),
    ]
    mine = client.get(f"{ORGANIZATIONS}/{created.json()['id']}").json()
    assert "manage_team" in mine["permissions"]
    assert "manage_team" not in client.get(f"{ORGANIZATIONS}/{first.id}").json()["permissions"]


def test_one_person_cannot_keep_creating_organizations(client_for):
    """Each one comes with a plan's free allowance of paid work."""
    client = client_for()

    answers = [client.post(ORGANIZATIONS, json={"name": "One more"}).status_code for _ in range(6)]

    assert answers == [201] * 5 + [429]
    assert client_for().post(ORGANIZATIONS, json={"name": "Theirs"}).status_code == 201


@pytest.mark.parametrize("name", ["", "   ", "x" * 201, "bad\nname"])
def test_bad_organization_names_are_refused(client_for, name):
    assert client_for().post(ORGANIZATIONS, json={"name": name}).status_code == 422


def test_a_member_without_the_permission_is_refused(app, client_for, organizations):
    router = organization_router("/probe", tags=["test"])

    @router.get("")
    def probe(access: Annotated[Access, allow(Permission.MANAGE_TEAM)]) -> str:
        return "allowed"

    app.include_router(router)
    path = f"{ORGANIZATIONS}/{organizations[0].id}/probe"

    assert client_for(organizations[0], Role.ADMIN).get(path).status_code == 200
    refused = client_for(organizations[0], Role.REVIEWER).get(path)
    assert (refused.status_code, refused.json()["error"]["code"]) == (403, "not_allowed")


def test_renaming_is_recorded_once(client_for, organizations, session):
    first, second = organizations
    client = client_for(first, Role.ADMIN)
    address = f"{ORGANIZATIONS}/{first.id}"

    renamed = client.patch(address, json={"name": "  Better name "})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == client.get(address).json()["name"] == "Better name"
    # The same name again is not a change.
    assert client.patch(address, json={"name": "Better name"}).status_code == 200

    entry = session.scalars(select(AuditLog)).one()
    assert (entry.organization_id, entry.actor_user_id) == (first.id, client.user_id)
    assert (entry.action, entry.target_id) == ("organization_renamed", first.id)
    assert entry.details == {"old_name": "First", "new_name": "Better name"}
    session.refresh(second)
    assert second.name == "Second"


@pytest.mark.parametrize("role", sorted(set(Role) - ADMINS))
def test_other_roles_cannot_rename(client_for, organizations, session, role):
    first, _ = organizations
    client = client_for(first, role)

    assert client.patch(f"{ORGANIZATIONS}/{first.id}", json={"name": "New"}).status_code == 403
    session.refresh(first)
    assert first.name == "First"


def test_another_organization_cannot_be_renamed(client_for, organizations, session):
    first, second = organizations
    client = client_for(first, Role.OWNER)

    assert client.patch(f"{ORGANIZATIONS}/{second.id}", json={"name": "New"}).status_code == 404
    assert set(session.scalars(select(Organization.name))) == {"First", "Second"}


@pytest.mark.parametrize("body", [{}, {"name": " "}, {"name": None}, {"name": "A", "id": "x"}])
def test_bad_renames_are_refused(client_for, organizations, body):
    client = client_for(organizations[0], Role.OWNER)

    assert client.patch(f"{ORGANIZATIONS}/{organizations[0].id}", json=body).status_code == 422
