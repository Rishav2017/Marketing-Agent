import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import delete, event, func, select, text
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.actions import (
    DETAILS,
    Action,
    MemberLeft,
    MemberRemoved,
    OrganizationCreated,
    Target,
    TargetType,
)
from reach_copilot.audit.models import AuditLog
from reach_copilot.audit.record import record, record_as, record_by_system
from reach_copilot.jobs.job import JobContext, organization_job
from reach_copilot.models import Organization, Role, User
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import permissions_for

START = datetime(2026, 1, 1, tzinfo=UTC)


def path(organization):
    return f"/api/v1/organizations/{organization.id}/audit-log"


def entry(organization, **values):
    return AuditLog(
        **{
            "organization_id": organization.id,
            "action": Action.ORGANIZATION_CREATED,
            "target_type": TargetType.ORGANIZATION,
            "target_id": organization.id,
            "details": {"name": organization.name},
        }
        | values
    )


@pytest.fixture
def entries(session, organizations):
    """One entry in each organization."""
    pair = [entry(organization) for organization in organizations]
    session.add_all(pair)
    session.commit()
    return pair


def count(session):
    return session.scalar(select(func.count()).select_from(AuditLog))


@pytest.mark.parametrize(
    "change",
    [
        "UPDATE audit_logs SET action = 'other'",
        "UPDATE audit_logs SET action = 'other' WHERE false",
        "DELETE FROM audit_logs",
        "TRUNCATE audit_logs",
        "TRUNCATE organizations CASCADE",
        "INSERT INTO audit_logs OVERRIDING SYSTEM VALUE SELECT * FROM audit_logs"
        " ON CONFLICT (id) DO UPDATE SET action = 'other'",
    ],
)
def test_the_database_refuses_changes(owner_engine, session, entries, change):
    # Even the tables' owner, whom row-level security does not limit here.
    with pytest.raises(IntegrityError, match="append-only"), owner_engine.begin() as connection:
        connection.execute(text(change))

    assert session.scalars(select(AuditLog.action)).all() == [Action.ORGANIZATION_CREATED] * 2


def test_deleting_an_organization_removes_only_its_own_entries(session, organizations, entries):
    first, second = organizations
    kept = second.id

    session.delete(first)
    session.commit()

    assert session.scalars(select(AuditLog.organization_id)).all() == [kept]


def test_entries_cannot_be_deleted_in_the_same_transaction_as_another_organization(
    session, organizations, entries
):
    first, second = organizations
    session.delete(first)
    session.flush()

    with pytest.raises(IntegrityError, match="append-only"):
        session.execute(delete(AuditLog).where(AuditLog.organization_id == second.id))


def test_an_actor_needs_both_an_id_and_an_email(session, organizations):
    session.add(entry(organizations[0], actor_user_id=uuid.uuid4()))

    with pytest.raises(IntegrityError, match="actor_id_with_email"):
        session.commit()


def test_history_survives_the_person(client_for, organizations, session):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    user = session.get_one(User, client.user_id)
    email = user.email
    target = Target(TargetType.ORGANIZATION, first.id)
    details = OrganizationCreated(name="First")
    record_as(user, session, first.id, Action.ORGANIZATION_CREATED, target, details)
    session.commit()

    session.delete(user)
    session.commit()

    [listed] = client_for(first, Role.OWNER).get(path(first)).json()["entries"]
    assert (listed["actor_user_id"], listed["actor_email"]) == (str(client.user_id), email)


def test_creating_an_organization_is_recorded(client_for, session):
    client = client_for()
    email = session.get_one(User, client.user_id).email

    created = client.post("/api/v1/organizations", json={"name": "Mine"}).json()

    page = client.get(f"/api/v1/organizations/{created['id']}/audit-log").json()
    [listed] = page["entries"]
    assert listed.pop("id")
    assert datetime.fromisoformat(listed.pop("created_at")).tzinfo
    assert listed == {
        "actor_user_id": str(client.user_id),
        "actor_email": email,
        "action": "organization_created",
        "target_type": "organization",
        "target_id": created["id"],
        "details": {"name": "Mine"},
    }
    assert page["next_cursor"] is None


SIGN_UP = {
    "email": "Ana@example.com",
    "password": "correct horse battery",
    "organization_name": "Acme",
}


def test_signing_up_is_recorded(app, session):
    with TestClient(app) as client:
        assert client.post("/api/v1/auth/sign-up", json=SIGN_UP).status_code == 202

    saved = session.scalars(select(AuditLog)).one()
    user = session.scalars(select(User)).one()
    organization = session.scalars(select(Organization)).one()
    assert (saved.actor_user_id, saved.actor_email) == (user.id, "ana@example.com")
    assert saved.organization_id == saved.target_id == organization.id
    assert (saved.action, saved.details) == ("organization_created", {"name": "Acme"})


@pytest.fixture
def broken_log():
    """Makes every audit entry fail to save."""

    def fail(*_):
        raise RuntimeError("audit log broken")

    event.listen(AuditLog, "before_insert", fail)
    yield
    event.remove(AuditLog, "before_insert", fail)


def test_nothing_is_created_when_the_entry_cannot_be_saved(client_for, session, broken_log):
    client = client_for()

    assert client.post("/api/v1/organizations", json={"name": "Mine"}).status_code == 500
    assert client.post("/api/v1/auth/sign-up", json=SIGN_UP).status_code == 500

    assert session.scalars(select(Organization)).all() == []
    assert session.scalars(select(User.id)).all() == [client.user_id]


def test_a_member_action_is_saved_only_with_its_change(
    client_for, organizations, session, session_for
):
    first, _ = organizations
    user = session.get_one(User, client_for(first, Role.OWNER).user_id)
    roles = (Role.OWNER,)
    own = session_for(first)
    access = Access(first.id, user, roles, permissions_for(roles), own)
    target = Target(TargetType.USER, uuid.uuid4())
    details = MemberRemoved(email="gone@example.com", roles=[Role.ANALYST])

    record(access, Action.MEMBER_REMOVED, target, details)
    own.rollback()
    assert count(session) == 0

    record(access, Action.MEMBER_REMOVED, target, details)
    own.commit()
    saved = session.scalars(select(AuditLog)).one()
    assert (saved.organization_id, saved.actor_user_id) == (first.id, user.id)
    assert saved.details == {"email": "gone@example.com", "roles": ["analyst"]}


def test_a_job_records_without_a_person(database, organizations, session):
    first, _ = organizations

    @organization_job()
    def rename(job_session):
        target = Target(TargetType.ORGANIZATION, first.id)
        details = OrganizationCreated(name="First")
        record_by_system(job_session, Action.ORGANIZATION_CREATED, target, details)

    rename.run(JobContext(database, broker=None), str(first.id))

    saved = session.scalars(select(AuditLog)).one()
    assert saved.organization_id == first.id
    assert (saved.actor_user_id, saved.actor_email) == (None, None)


def test_details_must_match_the_action(session, organizations):
    assert set(DETAILS) == set(Action)
    target = Target(TargetType.USER, uuid.uuid4())

    with pytest.raises(TypeError, match="MemberRemoved"):
        record_by_system(session, Action.MEMBER_REMOVED, target, MemberLeft(roles=[Role.ADMIN]))
    with pytest.raises(ValidationError):
        OrganizationCreated(name="First", password="extra")


def test_pages_are_newest_first_and_stay_stable(client_for, organizations, session):
    first, _ = organizations
    client = client_for(first, Role.ADMIN)
    expected = []
    for n in range(6):
        # The server's clock goes backwards. The order stays the one in which things happened.
        row = entry(first, created_at=START - timedelta(days=n // 2))
        session.add(row)
        session.commit()
        expected.insert(0, str(row.id))

    seen, cursor = [], None
    for _ in range(2):
        params = {"limit": 3} | ({"cursor": cursor} if cursor else {})
        page = client.get(path(first), params=params).json()
        seen += [item["id"] for item in page["entries"]]
        cursor = page["next_cursor"]
        # A new entry while someone is reading must not shift the older pages.
        session.add(entry(first))
        session.commit()

    assert seen == expected
    assert cursor is None


def test_filters(client_for, organizations, session):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    ana, ben = uuid.uuid4(), uuid.uuid4()
    session.add_all(
        entry(
            first,
            created_at=START + timedelta(days=day),
            actor_user_id=actor,
            actor_email="someone@example.com",
            action=action,
        )
        for day, actor, action in [
            (0, ana, Action.MEMBER_LEFT),
            (1, ben, Action.MEMBER_LEFT),
            (2, ana, Action.MEMBER_INVITED),
        ]
    )
    session.commit()

    def days(**params):
        response = client.get(path(first), params=params)
        assert response.status_code == 200
        return [
            (datetime.fromisoformat(item["created_at"]) - START).days
            for item in response.json()["entries"]
        ]

    def at(day):
        return (START + timedelta(days=day)).isoformat()

    assert days() == [2, 1, 0]
    assert days(action="member_left") == [1, 0]
    assert days(actor_user_id=str(ana)) == [2, 0]
    assert days(since=at(1)) == [2, 1]
    assert days(until=at(1)) == [0]
    assert days(action="member_left", actor_user_id=str(ana), since=at(0), until=at(2)) == [0]


@pytest.mark.parametrize(
    "params",
    [
        {"action": "unknown"},
        {"actor_user_id": "me"},
        {"since": "2026-01-01T00:00:00"},  # no time zone
        {"limit": 0},
        {"limit": 101},
        {"cursor": "x"},
        {"cursor": str(uuid.uuid4())},
    ],
)
def test_bad_filters_are_refused(client_for, organizations, params):
    first, _ = organizations
    assert client_for(first, Role.OWNER).get(path(first), params=params).status_code == 422


@pytest.mark.parametrize("role", Role)
def test_only_owners_and_admins_can_read_it(client_for, organizations, role):
    first, _ = organizations
    expected = 200 if role in (Role.OWNER, Role.ADMIN) else 403

    assert client_for(first, role).get(path(first)).status_code == expected


def test_another_organization_stays_out_of_reach(client_for, organizations, entries):
    first, second = organizations
    client = client_for(first, Role.OWNER)

    assert client.get(path(second)).status_code == 404
    listed = client.get(path(first)).json()["entries"]
    assert [item["id"] for item in listed] == [str(entries[0].id)]
    foreign_cursor = client.get(path(first), params={"cursor": str(entries[1].id)})
    assert foreign_cursor.json()["error"]["code"] == "invalid_cursor"


def test_the_log_cannot_be_changed_over_http(client_for, organizations, entries):
    client = client_for(organizations[0], Role.OWNER)

    for method in ("POST", "PUT", "PATCH", "DELETE"):
        assert client.request(method, path(organizations[0])).status_code == 405
