import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from dramatiq import Message
from pydantic import ValidationError
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import IntegrityError
from waiting import wait_for_blocked_queries

from reach_copilot.email import FakeEmailSender, Mailer
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.job import QUEUE, JobContext
from reach_copilot.models import OrganizationMember, Role, User
from reach_copilot.notifications.jobs import (
    EMAIL_WITHIN,
    KEEP_NOTIFICATIONS,
    RETRY_AFTER,
    delete_old_notifications,
    email_organization_members,
    send_notification_emails,
)
from reach_copilot.notifications.kinds import (
    KINDS,
    ApprovalPending,
    DraftsReady,
    Kind,
    KnowledgeFailed,
    OpportunitiesFound,
)
from reach_copilot.notifications.models import Notification, NotificationPreference
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.permissions import Permission
from reach_copilot.tenancy import OrganizationScopeError, organization_session

FOUND = OpportunitiesFound(count=3)
PENDING = ApprovalPending(thread_id=uuid.UUID(int=2), draft_id=uuid.UUID(int=1), community="saas")


def path(organization, end=""):
    return f"/api/v1/organizations/{organization.id}/notifications{end}"


def found(session, recipients=Permission.VIEW_WORK, key="scan-1"):
    notify(session, Kind.OPPORTUNITIES_FOUND, recipients, FOUND, key)
    session.commit()


def pending(session, recipients=Permission.APPROVE_DRAFTS, key="draft-1"):
    notify(session, Kind.APPROVAL_PENDING, recipients, PENDING, key)
    session.commit()


def told(session):
    session.expire_all()
    return sorted(session.scalars(select(Notification.user_id)))


def set_all(session, **values):
    session.execute(update(Notification).values(**values))
    session.commit()


class FlakySender(FakeEmailSender):
    """Fails for the given addresses, or for everyone."""

    def __init__(self, refuses=None):
        super().__init__()
        self.refuses, self.attempts = refuses, 0

    def send(self, message):
        self.attempts += 1
        if self.refuses is None or message.to in self.refuses:
            raise ConnectionError(message.to)
        super().send(message)


@pytest.fixture
def mail(database, redis_client):
    """Runs the email jobs as a worker would, and returns what was sent."""

    def run(sender=None):
        sender = sender or FakeEmailSender()
        broker = build_broker(redis_client)
        context = JobContext(database, broker, Mailer(sender, "https://app.example.com"))
        redis_client.flushdb()
        send_notification_emails.run(context, "now")
        for message in redis_client.hvals(f"dramatiq:{QUEUE}.msgs"):
            email_organization_members.run(context, *Message.decode(message).args)
        return sender.sent

    return run


def test_every_kind_has_rules():
    assert set(KINDS) == set(Kind)


def test_recipients_by_permission(session, session_for, organizations, client_for):
    first, second = organizations
    reviewer = client_for(first, Role.REVIEWER)
    owner = client_for(first, Role.OWNER)
    client_for(first, Role.ANALYST)
    client_for(first, Role.PUBLISHER)
    client_for(second, Role.OWNER)

    pending(session_for(first))

    assert told(session) == sorted([reviewer.user_id, owner.user_id])


def test_recipients_by_member_skip_outsiders_and_wrong_roles(
    session, session_for, organizations, client_for
):
    first, second = organizations
    reviewer = client_for(first, Role.REVIEWER)
    client_for(first, Role.REVIEWER)
    analyst = client_for(first, Role.ANALYST)
    other = client_for(second, Role.OWNER)

    found(session_for(first), [reviewer.user_id, analyst.user_id, other.user_id, uuid.uuid4()])

    assert told(session) == [reviewer.user_id]


def test_an_event_notifies_once(session, session_for, organizations, client_for):
    first, second = organizations
    client_for(first, Role.REVIEWER)
    client_for(second, Role.REVIEWER)
    for _ in range(2):
        found(session_for(first))
    found(session_for(first), key="scan-2")
    found(session_for(second))
    pending(session_for(first), key="scan-1")

    assert len(told(session)) == 4


def test_two_jobs_at_once_notify_once(session, database, organizations, client_for):
    client_for(organizations[0], Role.REVIEWER)
    client_for(organizations[0], Role.OWNER)
    organization_id = organizations[0].id

    def run(_):
        with organization_session(database, organization_id) as own:
            found(own)

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(run, range(16)))
    assert len(told(session)) == 2


def test_a_notification_is_saved_with_its_change_or_not_at_all(
    session, session_for, organizations, client_for
):
    client_for(organizations[0], Role.REVIEWER)
    own = session_for(organizations[0])
    notify(own, Kind.OPPORTUNITIES_FOUND, Permission.VIEW_WORK, FOUND, "scan-1")
    own.rollback()
    assert told(session) == []


def test_a_member_being_removed_does_not_break_the_callers_work(
    session, database, owner_engine, organizations, client_for
):
    leaver = client_for(organizations[0], Role.REVIEWER)
    stays = client_for(organizations[0], Role.REVIEWER)
    organization_id = organizations[0].id

    def run():
        with organization_session(database, organization_id) as own:
            found(own)

    session.execute(delete(OrganizationMember).where(OrganizationMember.user_id == leaver.user_id))
    with ThreadPoolExecutor(1) as pool:
        work = pool.submit(run)
        wait_for_blocked_queries(owner_engine, 1)
        session.commit()
        work.result(timeout=10)
    assert told(session) == [stays.user_id]


def test_misuse_is_refused(session, session_for, organizations):
    own = session_for(organizations[0])
    with pytest.raises(TypeError):
        notify(own, Kind.DRAFTS_READY, Permission.VIEW_WORK, FOUND, "x")
    for key in ("", "x" * 201):
        with pytest.raises(ValueError):
            notify(own, Kind.OPPORTUNITIES_FOUND, Permission.VIEW_WORK, FOUND, key)
    with pytest.raises(OrganizationScopeError):
        notify(session, Kind.OPPORTUNITIES_FOUND, Permission.VIEW_WORK, FOUND, "x")


def test_payloads_stay_small_and_hold_no_usernames():
    long = KnowledgeFailed(source_id=uuid.uuid4(), name="a\n" + "b" * 500)
    assert len(long.name) == 100 and long.name.startswith("a b")
    with pytest.raises(ValidationError):
        DraftsReady(thread_id=uuid.uuid4(), community="u_someone")
    with pytest.raises(ValidationError):
        DraftsReady(thread_id=uuid.uuid4(), text="the whole reply")


def test_list_pages_and_unread_filter(session, session_for, organizations, client_for):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    own = session_for(organization)
    for number in range(5):
        found(own, key=str(number))

    first = client.get(path(organization), params={"limit": 2}).json()
    assert first["items"][0]["kind"] == "opportunities_found"
    assert first["items"][0]["payload"] == {"count": 3}
    assert set(first["items"][0]) == {"id", "kind", "payload", "created_at", "read_at"}
    ids, cursor = [item["id"] for item in first["items"]], first["next_cursor"]
    # Reading the last one seen must not break the next unread page.
    assert client.post(path(organization, f"/{cursor}/read")).status_code == 204
    while cursor:
        params = {"limit": 2, "cursor": cursor, "unread": True}
        page = client.get(path(organization), params=params).json()
        ids += [item["id"] for item in page["items"]]
        cursor = page["next_cursor"]
    newest = select(Notification.id).order_by(Notification.created_at.desc())
    assert ids == [str(id) for id in session.scalars(newest)]

    unread = client.get(path(organization), params={"unread": True}).json()["items"]
    assert len(unread) == 4 and all(item["read_at"] is None for item in unread)
    wrong = client.get(path(organization), params={"cursor": str(uuid.uuid4())})
    assert wrong.json()["error"]["code"] == "invalid_cursor"


def test_reading_and_counting(session, session_for, organizations, client_for):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    for number in range(3):
        found(session_for(organization), key=str(number))

    def unread():
        return client.get(path(organization, "/unread-count")).json()

    assert unread() == {"unread": 3}
    one = client.get(path(organization)).json()["items"][0]["id"]
    client.post(path(organization, f"/{one}/read"))
    first_time = session.scalar(select(Notification.read_at).where(Notification.id == one))
    client.post(path(organization, f"/{one}/read"))
    session.expire_all()
    again = session.scalar(select(Notification.read_at).where(Notification.id == one))
    assert first_time == again is not None
    assert unread() == {"unread": 2}
    assert client.post(path(organization, "/read-all")).status_code == 204
    assert unread() == {"unread": 0}


def test_the_count_stops_at_a_hundred(session, organizations, client_for):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    session.add_all(
        Notification(
            organization_id=organization.id,
            user_id=client.user_id,
            kind=Kind.OPPORTUNITIES_FOUND,
            payload={"count": 1},
            dedupe_key=str(number),
        )
        for number in range(105)
    )
    session.commit()
    assert client.get(path(organization, "/unread-count")).json() == {"unread": 100}


def test_a_person_only_reaches_their_own(session, session_for, organizations, client_for):
    first, second = organizations
    reviewer = client_for(first, Role.REVIEWER)
    colleague = client_for(first, Role.OWNER)
    outsider = client_for(second, Role.OWNER)
    found(session_for(first), [reviewer.user_id])
    id = session.scalar(select(Notification.id))

    assert colleague.get(path(first)).json()["items"] == []
    assert colleague.get(path(first), params={"cursor": str(id)}).status_code == 422
    assert colleague.get(path(first, "/unread-count")).json() == {"unread": 0}
    assert colleague.post(path(first, f"/{id}/read")).status_code == 404
    colleague.post(path(first, "/read-all"))
    colleague.put(path(first, "/preferences/opportunities_found"), json={"delivery": "off"})

    assert outsider.post(path(second, f"/{id}/read")).status_code == 404
    calls = [
        ("GET", "", None),
        ("GET", "/unread-count", None),
        ("POST", f"/{id}/read", None),
        ("POST", "/read-all", None),
        ("GET", "/preferences", None),
        ("PUT", "/preferences/opportunities_found", {"delivery": "off"}),
    ]
    for method, end, body in calls:
        assert outsider.request(method, path(first, end), json=body).status_code == 404

    assert reviewer.get(path(first, "/unread-count")).json() == {"unread": 1}
    kept = reviewer.get(path(first, "/preferences")).json()["items"]
    assert {"kind": "opportunities_found", "delivery": "in_app"} in kept


def test_the_database_keeps_organizations_apart(session, session_for, organizations, client_for):
    first, second = organizations
    client = client_for(first, Role.REVIEWER)
    client.put(path(first, "/preferences/drafts_ready"), json={"delivery": "off"})
    found(session_for(first))

    other = session_for(second)
    for table in ("notifications", "notification_preferences"):
        assert other.scalar(text(f"SELECT count(*) FROM {table}")) == 0
    for row in (
        Notification(user_id=client.user_id, kind="x", payload={}, dedupe_key="x"),
        NotificationPreference(user_id=client.user_id, kind="x", delivery="off"),
    ):
        other.add(row)
        with pytest.raises(IntegrityError):  # That person is not a member of the second one.
            other.flush()
        other.rollback()


def test_roles_decide_which_kinds_a_person_sees(session, session_for, organizations, client_for):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    found(session_for(organization))
    session.execute(update(OrganizationMember).values(roles=[Role.ANALYST]))
    session.commit()

    assert client.get(path(organization)).json()["items"] == []
    assert client.get(path(organization, "/unread-count")).json() == {"unread": 0}
    preferences = client.get(path(organization, "/preferences")).json()["items"]
    assert [item["kind"] for item in preferences] == ["visibility_report_ready"]
    change = client.put(path(organization, "/preferences/usage_limit"), json={"delivery": "off"})
    assert change.status_code == 403


def test_preferences(session, session_for, organizations, client_for, mail):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)

    def choose(kind, delivery):
        address = path(organization, f"/preferences/{kind}")
        return client.put(address, json={"delivery": delivery})

    assert choose("opportunities_found", "sometimes").status_code == 422
    assert choose("birthday", "off").status_code == 422
    choose("opportunities_found", "in_app_and_email")
    assert choose("approval_pending", "in_app").json() == {
        "kind": "approval_pending",
        "delivery": "in_app",
    }
    found(session_for(organization))
    pending(session_for(organization))
    assert [message.subject for message in mail()] == ["New high-intent opportunities"]

    choose("opportunities_found", "off")
    found(session_for(organization), key="scan-2")
    assert len(told(session)) == 2


def test_removing_a_member_removes_theirs(session, session_for, organizations, client_for):
    organization = organizations[0]
    owner = client_for(organization, Role.OWNER)
    leaver = client_for(organization, Role.REVIEWER)
    leaver.put(path(organization, "/preferences/drafts_ready"), json={"delivery": "off"})
    found(session_for(organization))
    member_id = session.scalar(
        select(OrganizationMember.id).where(OrganizationMember.user_id == leaver.user_id)
    )

    owner.delete(f"/api/v1/organizations/{organization.id}/members/{member_id}")

    assert told(session) == [owner.user_id]
    assert session.scalar(select(func.count()).select_from(NotificationPreference)) == 0


def test_an_email_goes_out_once(session, session_for, organizations, client_for, mail):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    pending(session_for(organization))
    pending(session_for(organization))

    (message,) = mail()
    assert message.to == session.get_one(User, client.user_id).email
    assert f"https://app.example.com/organizations/{organization.id}/notifications" in message.body
    assert "saas" not in message.subject + message.body
    assert mail() == []
    assert session.scalar(select(Notification.emailed_at)) is not None


def test_a_failed_email_is_tried_again_without_blocking_others(
    session, session_for, organizations, client_for, mail
):
    bad = client_for(organizations[0], Role.REVIEWER)
    client_for(organizations[0], Role.REVIEWER)
    client_for(organizations[1], Role.REVIEWER)
    pending(session_for(organizations[0]))
    pending(session_for(organizations[1]))
    bad_address = session.get_one(User, bad.user_id).email

    assert len(mail(FlakySender([bad_address]))) == 2
    assert mail() == []  # Not due yet.
    session.execute(
        update(Notification)
        .where(Notification.user_id == bad.user_id)
        .values(email_due_at=datetime.now(UTC))
    )
    session.commit()
    assert [message.to for message in mail()] == [bad_address]


def test_email_attempts_end(session, session_for, organizations, client_for, mail, monkeypatch):
    reported = []
    monkeypatch.setattr(
        "reach_copilot.notifications.jobs.report_error", lambda error, **tags: reported.append(tags)
    )
    client_for(organizations[0], Role.REVIEWER)
    pending(session_for(organizations[0]))
    sender = FlakySender()
    for _ in range(len(RETRY_AFTER)):
        mail(sender)
        assert session.scalar(select(Notification.email_due_at)) is not None
        set_all(session, email_due_at=datetime.now(UTC))
    mail(sender)

    session.expire_all()
    assert session.scalar(select(Notification.email_due_at)) is None
    assert sender.attempts == len(RETRY_AFTER) + 1
    assert reported == [{"job": "email_organization_members"}]


def test_a_worker_that_dies_while_sending_does_not_cause_a_second_email(
    session, session_for, organizations, client_for, mail
):
    client_for(organizations[0], Role.REVIEWER)
    pending(session_for(organizations[0]))

    class Dies(FakeEmailSender):
        def send(self, message):
            super().send(message)
            raise KeyboardInterrupt

    sender = Dies()
    with pytest.raises(KeyboardInterrupt):
        mail(sender)
    assert len(sender.sent) == 1
    assert mail() == []


@pytest.mark.parametrize("change", ["left", "read", "off", "role", "inactive", "old"])
def test_no_email_when_things_changed_before_it_went_out(
    session, session_for, organizations, client_for, mail, change
):
    organization = organizations[0]
    client = client_for(organization, Role.REVIEWER)
    pending(session_for(organization))
    if change == "left":
        session.add(
            OrganizationMember(
                organization_id=organizations[1].id, user_id=client.user_id, roles=[Role.OWNER]
            )
        )
        session.execute(
            delete(OrganizationMember).where(OrganizationMember.organization_id == organization.id)
        )
    elif change == "read":
        client.post(path(organization, "/read-all"))
    elif change == "off":
        client.put(path(organization, "/preferences/approval_pending"), json={"delivery": "off"})
    elif change == "role":
        session.execute(update(OrganizationMember).values(roles=[Role.ANALYST]))
    elif change == "inactive":
        session.execute(update(User).values(is_active=False))
    else:
        session.execute(update(Notification).values(created_at=datetime.now(UTC) - EMAIL_WITHIN))
    session.commit()

    assert mail() == []


def test_emails_wait_while_there_is_no_sender(session, session_for, organizations, client_for):
    client_for(organizations[0], Role.REVIEWER)
    pending(session_for(organizations[0]))
    context = JobContext(session.get_bind(), broker=None)
    send_notification_emails.run(context, "now")
    email_organization_members.run(context, str(organizations[0].id))
    assert session.scalar(select(Notification.email_due_at)) is not None


def test_cleanup_removes_only_old_notifications(
    session, session_for, organizations, client_for, database
):
    for organization in organizations:
        client_for(organization, Role.REVIEWER)
        found(session_for(organization), key="old")
    set_all(session, created_at=datetime.now(UTC) - KEEP_NOTIFICATIONS - timedelta(minutes=1))
    found(session_for(organizations[0]), key="new")

    delete_old_notifications.run(JobContext(database, broker=None), "2026-12-28")

    assert session.scalars(select(Notification.dedupe_key)).all() == ["new"]
