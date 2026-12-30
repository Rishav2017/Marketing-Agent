"""Text people paste for a thread. All people and posts here are made up."""

import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.models import AuditLog
from reach_copilot.jobs.job import JobContext
from reach_copilot.jobs.scheduler import SCHEDULES
from reach_copilot.jobs.worker import JOBS
from reach_copilot.models import Organization, Role
from reach_copilot.notifications.models import Notification
from reach_copilot.platforms.reddit_text import clean_paste
from reach_copilot.threads.models import Thread, ThreadContent
from reach_copilot.threads.text_intake import (
    MAX_COMMENTS_LENGTH,
    MAX_POST_LENGTH,
    delete_old_thread_text,
    keep_after_publishing,
    thread_text,
)

NEW_POST = """r/smallbusiness
•
3h ago
quiet_harbor_42

Which CRM for a team of 5?

We outgrew our spreadsheet. Budget is about

50

dollars a month.

Upvote
45

Downvote

23
comments

Share
"""

NEW_COMMENTS = """Sort by:
Best

u/TealLantern avatar
TealLantern
•
2h ago
Top 1% Commenter
We moved from a spreadsheet last year.

It took 2 weeks, not 2 days.

Upvote
12

Downvote

Reply

Award

Share

quiet_harbor_42
OP
•
1h ago
•
Edited 45m ago
Thanks! Did you import old notes, u/TealLantern?

3

Reply

Share

[deleted]
•
1 hr. ago
Comment removed by moderator
2 more replies
Brisk-Walnut-5521 • 5 min. ago
I agree with quiet_harbor_42 here.
"""

OLD_POST = """Which CRM for a team of 5? (self.smallbusiness)
submitted 3 hours ago * by quiet_harbor_42
We outgrew our spreadsheet.
23 comments share save hide report [l+c]
"""

OLD_COMMENTS = """all 23 comments
sorted by: best
[–]TealLantern 12 points 2 hours ago* (last edited 1 hour ago) (1 child)
We moved from a spreadsheet last year.
permalink embed save report give award reply
[–]quiet_harbor_42[S] 1 point 1 hour ago (0 children)
Thanks! What did it cost?
permalink embed save parent report give award reply
[–]marsh_kettle Agency owner [score hidden] 40 minutes ago (0 children)
Ask for a trial.
permalink embed save report reply
[+]grumpy_pine comment score below threshold (2 children)
load more comments (4 replies)
"""


def path(organization, thread_id, rest="/text"):
    return f"/api/v1/organizations/{organization.id}/threads/{thread_id}{rest}"


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def reviewer(client_for, first):
    return client_for(first, Role.REVIEWER)


@pytest.fixture
def add_thread(session):
    def add(organization):
        now = datetime.now(UTC)
        thread = Thread(
            organization_id=organization.id,
            platform="reddit",
            external_id=uuid.uuid4().hex[:8],
            url="https://www.reddit.com/comments/abc1/",
            first_seen_at=now,
            last_seen_at=now,
        )
        session.add(thread)
        session.commit()
        return thread.id

    return add


@pytest.fixture
def thread_id(add_thread, first):
    return add_thread(first)


def rows(session):
    return session.scalar(select(func.count(ThreadContent.id)))


# Cleaning


def test_a_paste_from_the_current_layout():
    assert clean_paste(NEW_POST, NEW_COMMENTS) == (
        "Which CRM for a team of 5?\n\nWe outgrew our spreadsheet. Budget is about\n\n50\n\n"
        "dollars a month.",
        "[user]\nWe moved from a spreadsheet last year.\n\nIt took 2 weeks, not 2 days.\n\n"
        "[user]\nThanks! Did you import old notes, [user]?\n\n"
        "[user]\nComment removed by moderator\n\n[user]\nI agree with [user] here.",
    )


def test_a_paste_from_the_old_layout():
    assert clean_paste(OLD_POST, OLD_COMMENTS) == (
        "Which CRM for a team of 5? (self.smallbusiness)\n\n[user]\nWe outgrew our spreadsheet.",
        "[user]\nWe moved from a spreadsheet last year.\n\n[user]\nThanks! What did it cost?\n\n"
        "[user]\nAsk for a trial.\n\n[user]",
    )


@pytest.mark.parametrize(
    ("pasted", "stored"),
    [
        ("Hi\r\n\r\n\r\n\r\nthere\x00\x1b\u202e\u200b \ud800you\tall", "Hi\n\nthere you all"),
        (
            "See /u/teal_1, reddit.com/user/teal_1 and r/u_teal_1",
            "See [user], reddit.com[user] and [user]",
        ),
        (r"Ask u/teal\_lantern\_1 please", "Ask [user] please"),
        ("Posted by u/teal_1 3 hours ago\nHello", "Hello"),
        ("teal_1 12 points 3 hours ago\nHello, TEAL_1 again", "Hello, [user] again"),
        ("Ask Brisk-Walnut-5521 about it", "Ask [user] about it"),
        # Ordinary words that are also names, and things that only look like page controls.
        ("Pricing • 3h ago\nIs pricing fair?", "Is pricing fair?"),
        ("Seats:\n5\n10\nI save 3 hours a week", "Seats:\n5\n10\nI save 3 hours a week"),
        ("Reply to me and share this", "Reply to me and share this"),
        ("I started 3 days ago • no luck", "I started 3 days ago • no luck"),
        ("<b>Bold</b> and/or 👩‍💻", "<b>Bold</b> and/or 👩‍💻"),
    ],
)
def test_details_of_cleaning(pasted, stored):
    assert clean_paste(pasted, "") == (stored, "")


def test_what_cannot_be_recognised_stays():
    """Known gaps, written down so that a change to them is noticed."""
    for text in (
        "TealLantern\nI use a spreadsheet",
        "Regards, Maria",
        "TealLantern\n•\nvor 2 Std.",
    ):
        assert "[user]" not in clean_paste(text, "")[0]


@pytest.mark.parametrize(
    "piece",
    [
        "a" * 20 + "\n",
        "abc • 1h ago\n",
        "a_1 • 1h ago\na_1 ",
        "abc\n\n",
        "[–]abc ",
        "save ",
        "12 ",
        "abc OP ",
        "•\n",
        "submitted ",
        "A-",
        "\n",
    ],
)
def test_a_hostile_paste_is_cleaned_quickly(piece):
    text = (piece * MAX_COMMENTS_LENGTH)[:MAX_COMMENTS_LENGTH]
    started = time.process_time()
    clean_paste(text[:MAX_POST_LENGTH], text)
    assert time.process_time() - started < 2


# Saving


def test_text_is_saved_read_replaced_and_deleted(reviewer, first, thread_id, session):
    address = path(first, thread_id)
    missing = reviewer.get(address)
    assert (missing.status_code, missing.json()["error"]["code"]) == (404, "no_thread_text")

    saved = reviewer.put(address, json={"post": NEW_POST, "comments": NEW_COMMENTS})
    assert saved.status_code == 200, saved.text
    text = saved.json()
    run = reviewer.get(f"/api/v1/organizations/{first.id}/job-runs/{text.pop('job_run_id')}")
    assert run.json()["kind"] == "score_added_text"
    assert reviewer.get(address).json() == text
    assert "quiet_harbor" not in saved.text and "TealLantern" not in saved.text
    added, deleted = (datetime.fromisoformat(text[key]) for key in ("added_at", "delete_at"))
    assert deleted - added == timedelta(days=90)

    replaced = reviewer.put(address, json={"post": "Only this"}).json()
    assert (replaced["post"], replaced["comments"]) == ("Only this", None)
    assert replaced["delete_at"] > text["delete_at"]
    assert rows(session) == 1

    assert reviewer.delete(address).status_code == 204
    assert reviewer.delete(address).status_code == 204
    assert reviewer.get(address).status_code == 404
    session.rollback()
    assert rows(session) == 0


def test_the_number_of_days_can_be_set(app, reviewer, first, thread_id, test_settings):
    app.state.settings = test_settings.model_copy(update={"thread_text_days": 7})
    text = reviewer.put(path(first, thread_id), json={"post": "Hello"}).json()
    added, deleted = (datetime.fromisoformat(text[key]) for key in ("added_at", "delete_at"))
    assert deleted - added == timedelta(days=7)


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"post": "secret " * MAX_POST_LENGTH}, "post"),
        ({"post": "Hi", "comments": "secret " * MAX_COMMENTS_LENGTH}, "comments"),
        ({"post": ["secret"]}, "post"),
        ({"comments": "secret"}, "post"),
        ({"post": "Hi", "author": "secret"}, "author"),
    ],
)
def test_bad_text_is_refused_without_repeating_it(reviewer, first, thread_id, body, field):
    response = reviewer.put(path(first, thread_id), json=body)
    assert response.status_code == 422
    assert [item["field"] for item in response.json()["error"]["fields"]] == [field]
    assert "secret" not in response.text


@pytest.mark.parametrize("post", ["", " \n\x00", "teal_1 • 3h ago", "Upvote\n12\nShare"])
def test_a_post_without_words_is_refused(reviewer, first, thread_id, post):
    response = reviewer.put(path(first, thread_id), json={"post": post, "comments": "Fine"})
    assert (response.status_code, response.json()["error"]["code"]) == (422, "no_post_text")


def test_the_largest_text_fits_in_a_request(reviewer, first, thread_id):
    body = {"post": "é" * MAX_POST_LENGTH, "comments": "é" * MAX_COMMENTS_LENGTH}
    assert reviewer.put(path(first, thread_id), json=body).status_code == 200


# Deleting


def test_dismissing_deletes_the_text_at_once(reviewer, first, thread_id, session):
    address, thread = path(first, thread_id), path(first, thread_id, "")
    reviewer.put(address, json={"post": "Hello"})
    reviewer.patch(thread, json={"status": "saved"})
    assert reviewer.get(address).status_code == 200

    assert reviewer.patch(thread, json={"status": "dismissed"}).status_code == 200
    assert rows(session) == 0
    refused = reviewer.put(address, json={"post": "Hello"})
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "thread_dismissed")

    reviewer.patch(thread, json={"status": "new"})
    assert reviewer.get(address).status_code == 404
    assert reviewer.put(address, json={"post": "Hello"}).status_code == 200


def test_a_dismissed_thread_never_keeps_text_added_at_the_same_moment(
    reviewer, first, thread_id, session
):
    address, thread = path(first, thread_id), path(first, thread_id, "")

    def act(number):
        if number == 4:
            return reviewer.patch(thread, json={"status": "dismissed"}).status_code
        return reviewer.put(address, json={"post": f"Text {number}"}).status_code

    with ThreadPoolExecutor(8) as pool:
        codes = list(pool.map(act, range(8)))

    assert set(codes) <= {200, 409}
    assert rows(session) == 0


def test_the_daily_job_deletes_only_what_is_due(
    client_for, organizations, add_thread, session, database
):
    first, second = organizations
    kept, due, due_elsewhere = add_thread(first), add_thread(first), add_thread(second)
    for organization, thread in ((first, kept), (first, due), (second, due_elsewhere)):
        client = client_for(organization, Role.REVIEWER)
        assert client.put(path(organization, thread), json={"post": "Hello"}).status_code == 200
    session.execute(
        update(ThreadContent)
        .where(ThreadContent.thread_id.in_([due, due_elsewhere]))
        .values(delete_at=datetime.now(UTC) - timedelta(seconds=1))
    )
    session.commit()

    # It is out of reach even before the job runs.
    assert client_for(first, Role.REVIEWER).get(path(first, due)).status_code == 404
    assert thread_text(session, due) is None
    delete_old_thread_text.run(JobContext(database, broker=None), "2026-12-28")

    assert session.scalars(select(ThreadContent.thread_id)).all() == [kept]
    assert session.scalar(select(func.count(Thread.id))) == 3
    assert delete_old_thread_text in JOBS
    assert [s.every for s in SCHEDULES if s.job is delete_old_thread_text] == ["day"]


def test_publishing_counts_the_days_again(reviewer, first, thread_id, session_for):
    reviewer.put(path(first, thread_id), json={"post": "Hello"})
    session, published = session_for(first), datetime(2027, 1, 5, tzinfo=UTC)
    keep_after_publishing(session, thread_id, published, timedelta(days=30))
    assert thread_text(session, thread_id).delete_at == datetime(2027, 2, 4, tzinfo=UTC)


def test_deleting_the_organization_deletes_the_text(reviewer, first, thread_id, session):
    reviewer.put(path(first, thread_id), json={"post": "Hello"})
    session.delete(session.get_one(Organization, first.id))
    session.commit()
    assert rows(session) == 0


# Who can see it


@pytest.mark.parametrize("role", Role)
def test_roles(client_for, reviewer, first, thread_id, role):
    address = path(first, thread_id)
    reviewer.put(address, json={"post": "Hello"})
    client = client_for(first, role)
    edits = role in {Role.OWNER, Role.REVIEWER}

    assert client.get(address).status_code == (403 if role == Role.ANALYST else 200)
    assert client.put(address, json={"post": "Hi"}).status_code == (200 if edits else 403)
    assert client.delete(address).status_code == (204 if edits else 403)


def test_another_organization_cannot_reach_the_text(
    client_for, reviewer, organizations, thread_id, session, session_for
):
    first, second = organizations
    before = reviewer.put(path(first, thread_id), json={"post": "Hello"}).json()
    del before["job_run_id"]  # Only the answer to saving has it.
    stranger = client_for(second, Role.OWNER)

    for organization in organizations:
        address = path(organization, thread_id)
        assert stranger.get(address).status_code == 404
        assert stranger.put(address, json={"post": "Changed"}).status_code == 404
        assert stranger.delete(address).status_code == 404
    assert thread_text(session_for(second), thread_id) is None
    assert reviewer.get(path(first, thread_id)).json() == before

    now = datetime.now(UTC)
    session.add(
        ThreadContent(
            organization_id=second.id, thread_id=thread_id, post="x", added_at=now, delete_at=now
        )
    )
    with pytest.raises(IntegrityError):
        session.commit()


def test_the_text_stays_out_of_logs_and_records(
    app, reviewer, first, thread_id, session, session_for, monkeypatch, capfd, caplog
):
    address, words = path(first, thread_id), "Zebra spreadsheet"
    reviewer.put(address, json={"post": words, "comments": words})
    assert "Zebra" not in repr(thread_text(session_for(first), thread_id))

    # A database that refuses the row repeats it in its error message.
    monkeypatch.setattr(
        "reach_copilot.platforms.reddit_text.clean_paste", lambda *_: ("Zebra again", "\x00")
    )
    failed = reviewer.put(address, json={"post": words})
    assert failed.status_code == 500 and "Zebra" not in failed.text
    assert "unexpected_error" in caplog.text

    output = capfd.readouterr()
    assert "Zebra" not in output.out + output.err + caplog.text
    for table in (AuditLog, Notification):
        assert session.scalar(select(func.count(table.id))) == 0
