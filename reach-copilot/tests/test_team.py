import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from production import PRODUCTION
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from waiting import wait_for_blocked_queries

from reach_copilot.auth.sessions import hash_token
from reach_copilot.models import Organization, OrganizationMember, Role, User
from reach_copilot.organizations.permissions import permissions_for
from reach_copilot.settings import Settings
from reach_copilot.team.models import Invitation

GUEST = "guest@example.com"


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def outbox(app):
    return app.state.email_sender.sent


@pytest.fixture
def guest(client_for, session):
    """A signed-in person in no organization, who will be invited."""
    client = client_for()
    session.execute(update(User).where(User.id == client.user_id).values(email=GUEST))
    session.commit()
    return client


def path(organization, rest):
    return f"/api/v1/organizations/{organization.id}/{rest}"


def member_of(session, client, organization):
    session.rollback()
    return session.scalar(
        select(OrganizationMember).where(
            OrganizationMember.user_id == client.user_id,
            OrganizationMember.organization_id == organization.id,
        )
    )


def roles_of(session, client, organization):
    member = member_of(session, client, organization)
    return member and member.roles


def change(client, session, target, organization, *roles):
    member = member_of(session, target, organization)
    return client.patch(path(organization, f"members/{member.id}"), json={"roles": list(roles)})


def remove(client, session, target, organization):
    member = member_of(session, target, organization)
    return client.delete(path(organization, f"members/{member.id}"))


def leave(client, organization):
    return client.post(path(organization, "leave"))


def invite(client, organization, *roles, email=GUEST):
    return client.post(
        path(organization, "invitations"), json={"email": email, "roles": list(roles)}
    )


def token_in(message):
    return re.search(r"^http://localhost:3000/invitation#token=(\S+)$", message.body, re.M)[1]


def preview(client, token):
    return client.post("/api/v1/invitations/preview", json={"token": token})


def accept(client, token):
    return client.post("/api/v1/invitations/accept", json={"token": token})


def outcome(response):
    code = response.json()["error"]["code"] if response.status_code >= 400 else None
    return response.status_code, code


def count(session, model):
    session.rollback()
    return session.scalar(select(func.count()).select_from(model))


def at_the_same_time(owner_engine, session, organization, *calls):
    """Hold the team lock until every call waits for it, then let them race.

    A call is a signed-in client and what to do with it. The app serves all of them from one
    event loop, as it does in production.
    """

    def copy_of(client):
        copy = TestClient(client.app, cookies=dict(client.cookies), headers=client.headers)
        copy.portal = calls[0][0].portal
        return copy

    session.rollback()
    with ThreadPoolExecutor(len(calls)) as pool:
        lock = select(Organization).where(Organization.id == organization.id).with_for_update()
        session.scalars(lock).one()
        futures = [pool.submit(action, copy_of(client)) for client, action in calls]
        try:
            wait_for_blocked_queries(owner_engine, len(calls))
        finally:
            session.rollback()
        return [future.result() for future in futures]


NOT_FOUND = (404, "invitation_not_found")
LAST_OWNER = (409, "last_owner")
OWNER_REQUIRED = (403, "owner_required")
NOT_ALLOWED = (403, "not_allowed")


# Members


def test_every_member_can_list_the_team_page_by_page(client_for, session, organizations):
    first, second = organizations
    clients = [client_for(first, role) for role in (Role.OWNER, Role.ANALYST, Role.REVIEWER)]
    client_for(second, Role.OWNER)

    body = clients[1].get(path(first, "members")).json()

    assert body["total"] == 3
    names = [item["name"] for item in body["items"]]
    assert names == sorted(names)
    assert {item["user_id"] for item in body["items"]} == {str(c.user_id) for c in clients}
    page = clients[1].get(path(first, "members"), params={"limit": 2, "offset": 2}).json()
    assert page == {"items": body["items"][2:], "total": 3}
    for wrong in ({"limit": 0}, {"limit": 101}, {"offset": -1}):
        assert clients[1].get(path(first, "members"), params=wrong).status_code == 422


def test_an_admin_changes_roles_and_they_count_on_the_next_request(client_for, session, first):
    admin, other = client_for(first, Role.ADMIN), client_for(first, Role.ANALYST)
    assert other.get(path(first, "invitations")).status_code == 403

    response = change(admin, session, other, first, "admin", "publisher", "admin")

    assert response.status_code == 200
    assert response.json()["roles"] == ["admin", "publisher"]
    assert other.get(path(first, "invitations")).status_code == 200


@pytest.mark.parametrize("roles", [[], ["king"]])
def test_bad_roles_are_refused(client_for, session, first, roles):
    owner = client_for(first, Role.OWNER)

    assert change(owner, session, owner, first, *roles).status_code == 422
    assert invite(owner, first, *roles).status_code == 422


def test_removing_a_member_works_on_their_next_request(client_for, session, first):
    admin, other = client_for(first, Role.ADMIN), client_for(first, Role.REVIEWER)

    assert remove(admin, session, other, first).status_code == 204

    assert other.get(path(first, "members")).status_code == 404
    assert other.get("/api/v1/auth/me").json()["organizations"] == []


@pytest.mark.parametrize("role", [Role.RESEARCHER, Role.REVIEWER, Role.PUBLISHER, Role.ANALYST])
def test_other_roles_cannot_manage_the_team(client_for, session, first, role):
    client, other = client_for(first, role), client_for(first, Role.ANALYST)
    invitation = uuid.uuid4()

    for response in (
        change(client, session, client, first, "admin"),
        remove(client, session, other, first),
        client.get(path(first, "invitations")),
        invite(client, first, "analyst"),
        client.post(path(first, f"invitations/{invitation}/resend")),
        client.delete(path(first, f"invitations/{invitation}")),
    ):
        assert outcome(response) == NOT_ALLOWED
    assert roles_of(session, other, first) == ["analyst"]


def test_only_an_owner_touches_the_owner_role(client_for, session, first):
    owner, admin = client_for(first, Role.OWNER), client_for(first, Role.ADMIN)
    client_for(first, Role.OWNER)

    for response in (
        change(admin, session, admin, first, "owner"),
        change(admin, session, owner, first, "analyst"),
        change(admin, session, owner, first, "owner", "analyst"),
        remove(admin, session, owner, first),
        invite(admin, first, "analyst", "owner"),
    ):
        assert outcome(response) == OWNER_REQUIRED
    assert roles_of(session, owner, first) == ["owner"]

    assert change(owner, session, admin, first, "owner").status_code == 200
    assert remove(admin, session, owner, first).status_code == 204


def test_the_last_owner_stays(client_for, session, first):
    owner = client_for(first, Role.OWNER)
    admin = client_for(first, Role.ADMIN)

    assert outcome(change(owner, session, owner, first, "admin")) == LAST_OWNER
    assert outcome(remove(owner, session, owner, first)) == LAST_OWNER
    assert outcome(leave(owner, first)) == LAST_OWNER
    assert change(owner, session, owner, first, "owner", "reviewer").status_code == 200

    assert leave(admin, first).status_code == 204
    assert admin.get(path(first, "members")).status_code == 404


def test_two_owners_cannot_both_leave_at_the_same_moment(owner_engine, client_for, session, first):
    owners = [client_for(first, Role.OWNER) for _ in range(2)]

    responses = at_the_same_time(
        owner_engine,
        session,
        first,
        *[(owner, lambda client: leave(client, first)) for owner in owners],
    )

    assert sorted(map(outcome, responses)) == [(204, None), LAST_OWNER]
    assert count(session, OrganizationMember) == 1


@pytest.mark.parametrize(
    ("act", "loser"), [("remove", (404, "organization_not_found")), ("demote", NOT_ALLOWED)]
)
def test_two_owners_cannot_push_each_other_out(
    owner_engine, client_for, session, first, act, loser
):
    """The second request was allowed when it arrived, but not any more once it is its turn."""
    one, two = client_for(first, Role.OWNER), client_for(first, Role.OWNER)
    address = {
        client: path(first, f"members/{member_of(session, client, first).id}")
        for client in (one, two)
    }

    def push_out(client, target):
        if act == "remove":
            return client.delete(address[target])
        return client.patch(address[target], json={"roles": ["analyst"]})

    responses = at_the_same_time(
        owner_engine,
        session,
        first,
        (one, lambda c: push_out(c, two)),
        (two, lambda c: push_out(c, one)),
    )

    winner = 204 if act == "remove" else 200
    assert sorted(map(outcome, responses), key=str) == sorted([(winner, None), loser], key=str)
    session.rollback()
    owners = select(OrganizationMember).where(OrganizationMember.roles.contains(["owner"]))
    assert len(session.scalars(owners).all()) == 1


def test_another_organization_cannot_be_read_or_changed(client_for, session, organizations, outbox):
    first, second = organizations
    owner, outsider = client_for(first, Role.OWNER), client_for(second, Role.OWNER)
    invitation = invite(owner, first, "analyst").json()["id"]
    member = member_of(session, owner, first).id

    for organization in organizations:  # Through the other address, and through their own.
        for method, rest in (
            ("PATCH", f"members/{member}"),
            ("DELETE", f"members/{member}"),
            ("POST", f"invitations/{invitation}/resend"),
            ("DELETE", f"invitations/{invitation}"),
        ):
            body = {"roles": ["analyst"]} if method == "PATCH" else None
            assert outsider.request(method, path(organization, rest), json=body).status_code == 404
    for rest in ("members", "invitations"):
        assert outsider.get(path(first, rest)).status_code == 404
    assert leave(outsider, first).status_code == 404
    assert invite(outsider, first, "owner").status_code == 404
    assert outsider.get(path(second, "invitations")).json() == {"items": [], "total": 0}

    assert roles_of(session, owner, first) == ["owner"]
    assert owner.get(path(first, "invitations")).json()["total"] == 1
    assert len(outbox) == 1


# Sending invitations


def test_an_invitation_is_emailed_and_only_a_hash_is_stored(client_for, session, first, outbox):
    admin = client_for(first, Role.ADMIN)

    response = invite(admin, first, "publisher", "reviewer", email="Guest@Example.com")

    assert response.status_code == 201
    view = response.json()
    assert (view["email"], view["roles"]) == (GUEST, ["reviewer", "publisher"])
    assert [message.to for message in outbox] == [GUEST]
    assert "First" in outbox[0].body
    token = token_in(outbox[0])
    assert token not in response.text
    stored = session.scalars(select(Invitation)).one()
    assert stored.token_hash == hash_token(token)
    lifetime = stored.expires_at - datetime.now(UTC)
    assert timedelta(days=6, hours=23) < lifetime <= timedelta(days=7)
    assert admin.get(path(first, "invitations")).json() == {"items": [view], "total": 1}


def test_one_open_invitation_per_email_and_organization(client_for, session, organizations, outbox):
    first, second = organizations
    owner = client_for(first, Role.OWNER)
    invite(owner, first, "analyst")

    again = invite(owner, first, "reviewer", email="GUEST@example.com")
    assert outcome(again) == (409, "already_invited")
    assert invite(client_for(second, Role.OWNER), second, "analyst").status_code == 201
    assert len(outbox) == 2

    # An expired one does not stand in the way.
    session.execute(update(Invitation).values(expires_at=datetime.now(UTC)))
    session.commit()
    assert invite(owner, first, "reviewer").status_code == 201
    assert owner.get(path(first, "invitations")).json()["total"] == 1


def test_simultaneous_invitations_to_one_email_send_one(
    owner_engine, client_for, session, first, outbox
):
    owner = client_for(first, Role.OWNER)

    responses = at_the_same_time(
        owner_engine, session, first, *[(owner, lambda c: invite(c, first, "analyst"))] * 3
    )

    assert sorted(r.status_code for r in responses) == [201, 409, 409]
    assert len(outbox) == 1


def test_a_member_is_not_invited_again(client_for, session, first, guest, outbox):
    owner = client_for(first, Role.OWNER)
    session.add(
        OrganizationMember(organization_id=first.id, user_id=guest.user_id, roles=["admin"])
    )
    session.commit()

    assert outcome(invite(owner, first, "analyst")) == (409, "already_member")
    assert outbox == []


def test_resending_replaces_the_link(client_for, session, first, guest, outbox):
    owner = client_for(first, Role.OWNER)
    invitation = invite(owner, first, "analyst").json()
    session.execute(update(Invitation).values(expires_at=datetime.now(UTC)))
    session.commit()

    response = owner.post(path(first, f"invitations/{invitation['id']}/resend"))

    assert response.status_code == 200
    assert response.json()["expires_at"] > invitation["expires_at"]
    old, new = map(token_in, outbox)
    assert outcome(accept(guest, old)) == NOT_FOUND
    assert accept(guest, new).status_code == 200


def test_a_revoked_invitation_stops_working(client_for, session, first, guest, outbox):
    owner = client_for(first, Role.OWNER)
    address = path(first, f"invitations/{invite(owner, first, 'analyst').json()['id']}")

    assert owner.delete(address).status_code == 204

    assert outcome(accept(guest, token_in(outbox[0]))) == NOT_FOUND
    assert outcome(owner.delete(address)) == NOT_FOUND
    assert outcome(owner.post(f"{address}/resend")) == NOT_FOUND
    assert len(outbox) == 1


def test_an_admin_cannot_touch_an_owner_invitation(client_for, session, first, outbox):
    owner, admin = client_for(first, Role.OWNER), client_for(first, Role.ADMIN)
    address = path(first, f"invitations/{invite(owner, first, 'owner').json()['id']}")

    assert outcome(admin.post(f"{address}/resend")) == OWNER_REQUIRED
    assert outcome(admin.delete(address)) == OWNER_REQUIRED
    assert len(outbox) == 1


def test_invitations_end_when_their_sender_may_no_longer_send_them(
    client_for, session, first, limits
):
    limits(members=10)
    owner, sender = client_for(first, Role.OWNER), client_for(first, Role.OWNER)
    for role in ("owner", "admin", "analyst"):
        invite(sender, first, role, email=f"{role}@example.com")
    invite(owner, first, "owner")

    def still_invited():
        items = owner.get(path(first, "invitations")).json()["items"]
        return [item["email"].split("@")[0] for item in items]

    assert still_invited() == ["admin", "analyst", "guest", "owner"]
    change(owner, session, sender, first, "admin")
    assert still_invited() == ["admin", "analyst", "guest"]
    change(owner, session, sender, first, "analyst")
    assert still_invited() == ["guest"]

    change(owner, session, sender, first, "admin")
    invite(sender, first, "admin", email="friend@example.com")
    assert still_invited() == ["friend", "guest"]
    remove(owner, session, sender, first)
    assert still_invited() == ["guest"]


def test_an_invitation_cannot_name_a_sender_from_another_organization(
    client_for, session, organizations
):
    first, second = organizations
    outsider = client_for(second, Role.OWNER)
    session.add(
        Invitation(
            organization_id=first.id,
            email=GUEST,
            roles=["admin"],
            invited_by=outsider.user_id,
            token_hash="x",
            expires_at=datetime.now(UTC),
        )
    )
    with pytest.raises(IntegrityError):
        session.flush()


def test_nothing_is_saved_when_email_is_unavailable(client_for, app, session, first):
    owner = client_for(first, Role.OWNER)
    app.state.settings = Settings(**PRODUCTION)

    assert outcome(invite(owner, first, "analyst")) == (503, "email_unavailable")
    assert count(session, Invitation) == 0


# Accepting


def test_the_invited_person_sees_the_offer_and_joins(client_for, session, first, guest, outbox):
    invite(client_for(first, Role.OWNER), first, "reviewer", "publisher")
    token = token_in(outbox[0])

    assert preview(guest, token).json() == {
        "organization_name": "First",
        "roles": ["reviewer", "publisher"],
        "already_member": False,
    }
    assert roles_of(session, guest, first) is None

    joined = accept(guest, token)
    assert joined.status_code == 200
    assert joined.json() == {
        "id": str(first.id),
        "name": "First",
        "roles": ["reviewer", "publisher"],
        "permissions": sorted(permissions_for([Role.REVIEWER, Role.PUBLISHER])),
    }
    assert guest.get(path(first, "members")).json()["total"] == 2


def test_someone_without_an_account_signs_up_and_joins(client_for, session, first, outbox):
    invite(client_for(first, Role.OWNER), first, "analyst")
    token = token_in(outbox.pop())
    browser = client_for()
    browser.cookies.clear()
    account = {"email": GUEST, "password": "correct horse battery"}

    assert browser.post("/api/v1/auth/sign-up", json=account).status_code == 202
    assert accept(browser, token).status_code == 401  # The address is not confirmed yet.
    confirm = re.search(r"#token=(\S+)", outbox[0].body)[1]
    body = {"token": confirm, "password": account["password"]}
    assert browser.post("/api/v1/auth/verify-email", json=body).status_code == 204
    assert accept(browser, token).status_code == 200

    listed = browser.get("/api/v1/auth/me").json()["organizations"]
    assert [(item["name"], item["roles"]) for item in listed] == [("First", ["analyst"])]


def test_strangers_with_the_link_learn_nothing(client_for, session, first, outbox):
    owner = client_for(first, Role.OWNER)
    invite(owner, first, "admin")
    token, stranger = token_in(outbox[0]), client_for()

    for call in (preview, accept):
        wrong_person, made_up = call(stranger, token), call(stranger, "made-up")
        assert outcome(wrong_person) == outcome(made_up) == NOT_FOUND
        assert wrong_person.json()["error"]["message"] == made_up.json()["error"]["message"]
        assert outcome(call(owner, token)) == NOT_FOUND
    half_character = stranger.post(
        "/api/v1/invitations/accept",
        content=r'{"token": "\ud800"}',
        headers={"content-type": "application/json"},
    )
    assert outcome(half_character) == NOT_FOUND
    assert roles_of(session, stranger, first) is None
    stranger.cookies.clear()
    assert preview(stranger, token).status_code == accept(stranger, token).status_code == 401


def test_an_expired_invitation_does_not_work(client_for, session, first, guest, outbox):
    invite(client_for(first, Role.OWNER), first, "admin")
    session.execute(update(Invitation).values(expires_at=datetime.now(UTC)))
    session.commit()

    assert outcome(preview(guest, token_in(outbox[0]))) == NOT_FOUND
    assert outcome(accept(guest, token_in(outbox[0]))) == NOT_FOUND


def test_accepting_twice_keeps_the_roles_the_member_has_now(
    client_for, session, first, guest, outbox
):
    owner = client_for(first, Role.OWNER)
    invite(owner, first, "admin")
    token = token_in(outbox[0])
    accept(guest, token)
    change(owner, session, guest, first, "analyst")

    again = accept(guest, token)

    assert (again.status_code, again.json()["roles"]) == (200, ["analyst"])
    assert roles_of(session, guest, first) == ["analyst"]
    assert preview(guest, token).json() == {
        "organization_name": "First",
        "roles": ["analyst"],
        "already_member": True,
    }


def test_a_member_who_joined_another_way_keeps_their_roles(
    client_for, session, first, guest, outbox
):
    owner = client_for(first, Role.OWNER)
    invite(owner, first, "admin")
    session.add(
        OrganizationMember(organization_id=first.id, user_id=guest.user_id, roles=["analyst"])
    )
    session.commit()

    assert accept(guest, token_in(outbox[0])).json()["roles"] == ["analyst"]
    assert owner.get(path(first, "invitations")).json()["total"] == 0


def test_racing_accepts_join_once(owner_engine, client_for, session, first, guest, outbox):
    invite(client_for(first, Role.OWNER), first, "analyst")
    token = token_in(outbox[0])

    responses = at_the_same_time(
        owner_engine, session, first, *[(guest, lambda client: accept(client, token))] * 3
    )

    assert [response.status_code for response in responses] == [200] * 3
    assert count(session, OrganizationMember) == 2


def test_accepting_while_the_invitation_is_revoked(
    owner_engine, client_for, session, first, guest, outbox
):
    """Whoever goes first wins, and both answers fit what happened."""
    owner = client_for(first, Role.OWNER)
    address = path(first, f"invitations/{invite(owner, first, 'analyst').json()['id']}")

    accepted, revoked = at_the_same_time(
        owner_engine,
        session,
        first,
        (guest, lambda client: accept(client, token_in(outbox[0]))),
        (owner, lambda client: client.delete(address)),
    )

    joined = roles_of(session, guest, first) is not None
    assert (accepted.status_code, revoked.status_code) == ((200, 404) if joined else (404, 204))


def test_a_removed_member_cannot_return_with_the_old_link(
    client_for, session, first, guest, outbox
):
    owner = client_for(first, Role.OWNER)
    invite(owner, first, "admin")
    accept(guest, token_in(outbox[0]))
    remove(owner, session, guest, first)

    assert outcome(accept(guest, token_in(outbox[0]))) == NOT_FOUND
    # A new invitation does work.
    assert invite(owner, first, "analyst").status_code == 201
    assert accept(guest, token_in(outbox[1])).json()["roles"] == ["analyst"]


def test_team_changes_are_in_the_audit_log(client_for, session, first, guest, outbox):
    owner, other = client_for(first, Role.OWNER), client_for(first, Role.ANALYST)
    invite(owner, first, Role.REVIEWER)
    accept(guest, token_in(outbox[-1]))
    change(owner, session, guest, first, Role.PUBLISHER)
    change(owner, session, guest, first, Role.PUBLISHER)  # Nothing changed, so no entry.
    remove(owner, session, guest, first)
    leave(other, first)
    invitation = invite(owner, first, Role.ANALYST, email="new@example.com").json()
    revoked = owner.delete(path(first, f"invitations/{invitation['id']}"))
    assert revoked.status_code == 204

    entries = owner.get(path(first, "audit-log")).json()["entries"][::-1]

    actors = {str(owner.user_id): "owner", str(guest.user_id): "guest", str(other.user_id): "other"}
    assert [(actors[entry["actor_user_id"]], entry["action"]) for entry in entries] == [
        ("owner", "member_invited"),
        ("guest", "invitation_accepted"),
        ("owner", "member_roles_changed"),
        ("owner", "member_removed"),
        ("other", "member_left"),
        ("owner", "member_invited"),
        ("owner", "invitation_revoked"),
    ]
    assert entries[2]["details"] == {
        "email": GUEST,
        "old_roles": ["reviewer"],
        "new_roles": ["publisher"],
    }
    assert entries[3]["target_id"] == str(guest.user_id)


def test_one_person_can_send_only_so_many_invitations(client_for, first, outbox, limits):
    limits(members=100)
    owner, other = client_for(first, Role.OWNER), client_for(first, Role.OWNER)
    answers = [
        invite(owner, first, Role.ANALYST, email=f"p{number}@example.com").status_code
        for number in range(51)
    ]

    assert answers == [201] * 50 + [429]
    assert len(outbox) == 50
    assert invite(other, first, Role.ANALYST, email="more@example.com").status_code == 201
