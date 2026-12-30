import uuid
from datetime import UTC, datetime, timedelta

import pytest
from dramatiq import Message
from dramatiq.brokers.stub import StubBroker
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from reach_copilot.jobs.broker import job_middleware
from reach_copilot.jobs.job import QUEUE, JobContext, declare_jobs
from reach_copilot.jobs.scheduler import SCHEDULES
from reach_copilot.jobs.worker import JOBS
from reach_copilot.models import Organization, Poster, Role
from reach_copilot.notifications.models import Notification
from reach_copilot.replies.published_models import PublishedReply, PublishedReplyCheck
from reach_copilot.replies.reminders import remind_publishers, start_status_reminders
from reach_copilot.threads.models import Thread

NOW = datetime.now(UTC).replace(microsecond=0)
DAY = timedelta(days=1)


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def add_reply(session):
    """Adds a published reply, with its thread and poster, straight to the database."""

    def add(organization, publisher, *, ago=3 * DAY, **changes):
        external_id = uuid.uuid4().hex[:8]
        community = changes.get("community", "saas")
        thread = Thread(
            organization_id=organization.id,
            platform="reddit",
            external_id=external_id,
            url=f"https://www.reddit.com/comments/{external_id}/",
            community=community,
            title=changes.get("thread_title", "Which help desk?"),
            first_seen_at=NOW - 30 * DAY,
            last_seen_at=NOW - 30 * DAY,
            google_position=changes.pop("google_position", None),
            google_position_checked_at=changes.pop("google_position_checked_at", None),
        )
        poster = session.scalar(select(Poster).where(Poster.user_id == publisher.user_id))
        if poster is None:
            poster = Poster(
                organization_id=organization.id,
                user_id=publisher.user_id,
                name="Mira",
                job_title="Founder",
                reddit_username=f"mira_{external_id}",
                disclosure="I work at Acme.",
            )
        session.add_all([thread, poster])
        session.flush()
        values = {
            "organization_id": organization.id,
            "thread_id": thread.id,
            "platform": "reddit",
            "thread_external_id": external_id,
            "thread_url": thread.url,
            "thread_title": "Which help desk?",
            "community": community,
            "text": "Write down your needs first.",
            "fingerprint": "0" * 64,
            "outcome": "pass",
            "disclosure": poster.disclosure,
            "mentions_product": False,
            "poster_id": poster.id,
            "poster_name": poster.name,
            "reddit_username": poster.reddit_username,
            "published_by_user_id": publisher.user_id,
            "published_at": NOW - ago,
            "comment_id": "kx1",
            "url": f"https://www.reddit.com/comments/{external_id}/_/kx1/",
        }
        reply = PublishedReply(**values | changes)
        session.add(reply)
        session.commit()
        return reply

    return add


@pytest.fixture
def publisher(client_for, first):
    return client_for(first, Role.PUBLISHER)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/published-replies{rest}"


def look(client, organization, reply, status, ago=None, **values):
    if ago is not None:
        values["checked_at"] = (NOW - ago).isoformat()
    return client.post(path(organization, f"/{reply.id}/checks"), json={"status": status, **values})


def details(client, organization, reply):
    response = client.get(path(organization, f"/{reply.id}"))
    assert response.status_code == 200, response.text
    return response.json()


def listed(client, organization, **params):
    response = client.get(path(organization), params=params)
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


# Checks


def test_the_newest_check_counts_and_all_are_kept(first, publisher, add_reply):
    reply = add_reply(first, publisher)
    before = details(publisher, first, reply)
    assert (before["status"], before["status_checked_at"], before["upvotes"]) == (
        "unknown",
        None,
        None,
    )
    assert before["checks"] == before["positions"] == []

    response = look(publisher, first, reply, "live", ago=DAY, upvotes=5)
    assert response.status_code == 201, response.text
    check = response.json()
    assert (check["status"], check["upvotes"]) == ("live", 5)
    assert check["checked_by_email"].endswith("@example.com")
    # Entered later, but about an earlier day.
    assert look(publisher, first, reply, "locked", ago=2 * DAY, upvotes=2).status_code == 201
    view = details(publisher, first, reply)
    assert (view["status"], view["upvotes"]) == ("live", 5)
    assert datetime.fromisoformat(view["status_checked_at"]) == NOW - DAY
    assert [check["status"] for check in view["checks"]] == ["live", "locked"]

    # Without a number, the last known one keeps its own date.
    look(publisher, first, reply, "deleted")
    view = details(publisher, first, reply)
    assert (view["status"], view["upvotes"]) == ("deleted", 5)
    assert datetime.fromisoformat(view["upvotes_checked_at"]) == NOW - DAY
    assert datetime.fromisoformat(view["status_checked_at"]) >= NOW


def test_a_correction_for_the_same_moment_wins(first, publisher, add_reply):
    reply = add_reply(first, publisher)
    look(publisher, first, reply, "live", ago=DAY, upvotes=50)
    look(publisher, first, reply, "live", ago=DAY, upvotes=5)
    view = details(publisher, first, reply)
    assert view["upvotes"] == 5
    assert [check["upvotes"] for check in view["checks"]] == [5, 50]


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({"status": "live", "checked_at": (NOW + DAY).isoformat()}, "check_in_the_future"),
        ({"status": "live", "checked_at": (NOW - 9 * DAY).isoformat()}, "check_before_publishing"),
        ({"status": "live", "upvotes": 10**12}, "invalid_upvotes"),
        ({"status": "popular"}, "validation_error"),
        ({"status": "live", "checked_at": "2026-12-20T10:00:00"}, "validation_error"),
        ({"status": "live", "source": "scraper"}, "validation_error"),
    ],
)
def test_a_wrong_check_is_refused(first, publisher, add_reply, session, body, code):
    reply = add_reply(first, publisher)
    response = publisher.post(path(first, f"/{reply.id}/checks"), json=body)
    assert (response.status_code, response.json()["error"]["code"]) == (422, code)
    assert session.scalar(select(func.count(PublishedReplyCheck.id))) == 0


def test_a_removed_reply_is_told_once_to_its_publisher_and_reviewers(
    first, publisher, client_for, add_reply, session
):
    reviewer = client_for(first, Role.REVIEWER)
    client_for(first, Role.RESEARCHER)
    other = client_for(first, Role.PUBLISHER)
    reply = add_reply(first, publisher)
    look(publisher, first, reply, "removed", ago=2 * DAY)
    told = select(Notification.user_id, Notification.kind, Notification.payload)
    assert session.execute(told).all() == [
        (
            reviewer.user_id,
            "reply_removed",
            {"published_reply_id": str(reply.id), "community": "saas"},
        )
    ]
    # Seeing it again is no news. Coming back and being removed again is.
    look(other, first, reply, "removed", ago=DAY)
    session.commit()
    assert len(session.execute(told).all()) == 1
    look(other, first, reply, "live", ago=DAY)
    look(other, first, reply, "removed")
    session.commit()
    people = [user_id for user_id, *_ in session.execute(told)]
    assert sorted(people) == sorted([reviewer.user_id, reviewer.user_id, publisher.user_id])


def test_an_old_removal_does_not_alarm_anyone(first, publisher, client_for, add_reply, session):
    client_for(first, Role.REVIEWER)
    reply = add_reply(first, publisher)
    look(publisher, first, reply, "live")
    look(publisher, first, reply, "removed", ago=DAY)
    assert session.scalar(select(func.count(Notification.id))) == 0


def test_who_checked_is_hidden_after_they_left(first, publisher, client_for, add_reply, session):
    reply = add_reply(first, publisher)
    look(client_for(first, Role.PUBLISHER), first, reply, "live")
    session.execute(
        text("DELETE FROM organization_members WHERE user_id != :user"), {"user": publisher.user_id}
    )
    session.commit()
    [check] = details(publisher, first, reply)["checks"]
    assert (check["status"], check["checked_by_email"]) == ("live", None)


# The list


def test_filters_search_and_paging(first, publisher, client_for, add_reply, session):
    other = client_for(first, Role.PUBLISHER)
    old = add_reply(first, publisher, ago=20 * DAY, community="startups", text="Try 100% less.")
    new = add_reply(first, other, ago=2 * DAY, thread_title="Shared INBOX?", poster_name="Zoe")
    look(publisher, first, old, "live")
    everything = {"page": 1, "page_size": 1}
    page = publisher.get(path(first), params=everything).json()
    assert ([item["id"] for item in page["items"]], page["total"]) == ([str(new.id)], 2)
    assert listed(publisher, first, page=2, page_size=1) == [str(old.id)]

    for params, found in (
        ({"status": "live"}, old),
        ({"status": ["unknown", "removed"]}, new),
        ({"community": "r/Startups"}, old),
        ({"poster_id": str(new.poster_id)}, new),
        ({"published_from": (NOW - 5 * DAY).date().isoformat()}, new),
        ({"published_to": (NOW - 20 * DAY).date().isoformat()}, old),
        ({"search": "inbox"}, new),
        ({"search": "100% LESS"}, old),
    ):
        assert listed(publisher, first, **params) == [str(found.id)], params
    assert listed(publisher, first, search="nothing like it") == []
    day = new.published_at.date().isoformat()
    assert listed(publisher, first, published_from=day, published_to=day) == [str(new.id)]

    choices = publisher.get(path(first, "/filters")).json()
    assert choices["communities"] == ["saas", "startups"]
    assert [choice["name"] for choice in choices["publishers"]] == ["Mira", "Zoe"]


def test_sorting_puts_what_is_not_known_last(first, publisher, add_reply):
    never = add_reply(first, publisher, ago=4 * DAY)
    top = add_reply(
        first, publisher, ago=9 * DAY, google_position=1, google_position_checked_at=NOW - DAY
    )
    liked = add_reply(
        first, publisher, ago=6 * DAY, google_position=4, google_position_checked_at=NOW - DAY
    )
    look(publisher, first, top, "live", ago=2 * DAY, upvotes=-3)
    look(publisher, first, liked, "live", ago=DAY, upvotes=8)
    ids = {"never": str(never.id), "top": str(top.id), "liked": str(liked.id)}
    for sort, order in (
        ("published", ["never", "liked", "top"]),
        ("upvotes", ["liked", "top", "never"]),
        ("position", ["top", "liked", "never"]),
        ("needs_check", ["never", "top", "liked"]),
    ):
        assert listed(publisher, first, sort=sort) == [ids[name] for name in order], sort
    [item] = publisher.get(path(first), params={"search": "", "page": 3, "page_size": 1}).json()[
        "items"
    ]
    assert item["google_position"] == 1
    assert datetime.fromisoformat(item["google_position_checked_at"]) == NOW - DAY


# Who may do what


@pytest.mark.parametrize(
    ("role", "sees", "checks"),
    [
        (Role.OWNER, 200, 201),
        (Role.PUBLISHER, 200, 201),
        (Role.ADMIN, 200, 403),
        (Role.REVIEWER, 200, 403),
        (Role.ANALYST, 403, 403),
    ],
)
def test_roles(first, publisher, client_for, add_reply, role, sees, checks):
    reply = add_reply(first, publisher)
    person = client_for(first, role)
    for rest in ("", "/filters", f"/{reply.id}"):
        assert person.get(path(first, rest)).status_code == sees
    assert look(person, first, reply, "live").status_code == checks


def test_another_organization_sees_and_changes_nothing(
    organizations, publisher, client_for, add_reply, session
):
    first, second = organizations
    reply = add_reply(first, publisher)
    look(publisher, first, reply, "live")
    stranger = client_for(second, Role.OWNER)
    assert listed(stranger, second) == []
    assert stranger.get(path(second, "/filters")).json() == {"communities": [], "publishers": []}
    assert stranger.get(path(second, f"/{reply.id}")).status_code == 404
    assert look(stranger, second, reply, "removed").status_code == 404
    for rest in ("", "/filters", f"/{reply.id}"):
        assert stranger.get(path(first, rest)).status_code == 404
    assert look(stranger, first, reply, "removed").status_code == 404
    assert session.scalars(select(PublishedReplyCheck.status)).all() == ["live"]


def test_a_check_cannot_point_into_another_organization(
    organizations, publisher, add_reply, session
):
    first, second = organizations
    reply = add_reply(first, publisher)
    session.add(
        PublishedReplyCheck(
            organization_id=second.id,
            published_reply_id=reply.id,
            status="live",
            checked_at=NOW,
            checked_by_user_id=publisher.user_id,
        )
    )
    with pytest.raises(IntegrityError):
        session.commit()
    session.rollback()


def test_checks_go_with_their_organization(first, publisher, add_reply, session):
    look(publisher, first, add_reply(first, publisher), "live")
    session.delete(session.get_one(Organization, first.id))
    session.commit()
    assert session.scalar(select(func.count(PublishedReplyCheck.id))) == 0


# Reminders


@pytest.fixture
def remind(database, session, redis_client):
    """Runs the daily job and what it sends, and returns whom it reminded: person, reply, day."""

    def run():
        session.commit()
        broker = StubBroker(middleware=job_middleware(redis_client))
        declare_jobs(broker, database, [remind_publishers])
        start_status_reminders.run(JobContext(database, broker), "2026-12-29")
        for message in list(broker.queues[QUEUE].queue):
            organization_id = Message.decode(message).args[0]
            remind_publishers.run(JobContext(database, broker), organization_id)
        rows = session.scalars(
            select(Notification)
            .where(Notification.kind == "status_reminder")
            .order_by(Notification.created_at)
        )
        return [
            (row.user_id, row.payload["published_reply_id"], row.payload["day"]) for row in rows
        ]

    return run


@pytest.fixture
def move(owner_engine):
    """Lets time pass for a reply. Only the tables' owner can: the date is part of the record."""

    def move(reply, ago):
        with owner_engine.begin() as connection:
            connection.execute(text("ALTER TABLE published_replies DISABLE TRIGGER refuse_change"))
            connection.execute(
                text("UPDATE published_replies SET published_at = :at WHERE id = :id"),
                {"at": NOW - ago, "id": reply.id},
            )
            connection.execute(text("ALTER TABLE published_replies ENABLE TRIGGER refuse_change"))

    return move


def test_the_publisher_is_reminded_after_one_day_and_after_seven(
    first, publisher, client_for, add_reply, remind, move, session
):
    client_for(first, Role.OWNER)
    reply = add_reply(first, publisher, ago=DAY / 2)
    reply_id, person = reply.id, publisher.user_id
    assert remind() == []
    move(reply, 1.1 * DAY)
    assert remind() == remind() == [(person, str(reply_id), 1)]
    session.expire_all()
    move(reply, 7.1 * DAY)
    assert remind() == remind() == [(person, str(reply_id), 1), (person, str(reply_id), 7)]


def test_a_check_since_the_day_came_needs_no_reminder(first, publisher, add_reply, remind):
    answered = add_reply(first, publisher, ago=2 * DAY)
    look(publisher, first, answered, "live", ago=DAY / 2)
    look(publisher, first, add_reply(first, publisher, ago=8 * DAY), "live")
    # Looking after three days does not answer the reminder after seven.
    early = add_reply(first, publisher, ago=8 * DAY)
    early_id = str(early.id)
    look(publisher, first, early, "live", ago=5 * DAY)
    # Nothing more will happen to this one, and that one is too old.
    look(publisher, first, add_reply(first, publisher, ago=8 * DAY), "removed", ago=6 * DAY)
    add_reply(first, publisher, ago=20 * DAY)
    assert remind() == [(publisher.user_id, early_id, 7)]


def test_each_organization_reminds_its_own_publisher(
    organizations, publisher, client_for, add_reply, remind
):
    first, second = organizations
    theirs = client_for(second, Role.PUBLISHER)
    replies = add_reply(first, publisher), add_reply(second, theirs)
    expected = {(publisher.user_id, str(replies[0].id), 1), (theirs.user_id, str(replies[1].id), 1)}
    assert set(remind()) == expected


def test_the_reminder_jobs_are_scheduled_and_known_to_workers():
    assert start_status_reminders in [schedule.job for schedule in SCHEDULES]
    assert {start_status_reminders, remind_publishers} <= set(JOBS)
