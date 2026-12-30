import uuid
from datetime import UTC, datetime, timedelta

import pytest
import test_reply_workflow as workflow_tests
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from test_replies import DISCLOSURE
from test_reply_workflow import naming_product, refusal, words

from reach_copilot.models import Organization, Poster, Role
from reach_copilot.replies.approval_models import ReplyApproval
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.threads.models import Thread, ThreadContent

ai, first, owner = workflow_tests.ai, workflow_tests.first, workflow_tests.owner
add_policy, add_thread = workflow_tests.add_policy, workflow_tests.add_thread
desk = workflow_tests.desk


@pytest.fixture
def ready(desk, session):
    """Opens a thread with an approved reply: its desk, the request's path and the thread."""

    def approve(body):
        one = desk()
        request = one.approved(body)
        thread = session.get_one(Thread, one.thread_id)
        return one, f"{one.path}/requests/{request['id']}", thread

    return approve


@pytest.fixture
def account(session, first):
    """Changes the publisher's account numbers. They were entered today, unless it says when."""

    def change(age_days=900, karma=5000, days_ago=0):
        entered = datetime.now(UTC).date() - timedelta(days=days_ago)
        session.execute(
            update(Poster).values(
                account_age_days=age_days, account_karma=karma, account_entered_on=entered
            )
        )
        session.commit()

    return change


@pytest.fixture
def earlier(session, first):
    """Adds a published reply from before."""

    def add(*, ago=timedelta(days=1), mentions_product=False, **changes):
        poster = session.scalars(select(Poster).where(Poster.organization_id == first.id)).one()
        values = {
            "organization_id": first.id,
            "platform": "reddit",
            "thread_external_id": uuid.uuid4().hex[:8],
            "thread_url": "https://www.reddit.com/comments/abc/",
            "text": "Words.",
            "fingerprint": "0" * 64,
            "outcome": "pass",
            "disclosure": DISCLOSURE,
            "mentions_product": mentions_product,
            "poster_id": poster.id,
            "poster_name": poster.name,
            "reddit_username": poster.reddit_username,
            "published_by_user_id": uuid.uuid4(),
            "published_at": datetime.now(UTC) - ago,
            "comment_id": "kx1",
            "url": "https://www.reddit.com/comments/abc/_/kx1/",
        }
        row = PublishedReply(**values | changes)
        session.add(row)
        session.flush()
        return row

    return add


def comment_link(thread, comment="KX12ab"):
    return f"https://old.reddit.com/r/smallbusiness/comments/{thread.external_id}/x/{comment}/?a=b"


def warned(client, path):
    response = client.get(f"{path}/publishing")
    assert response.status_code == 200, response.text
    return [warning["code"] for warning in response.json()["warnings"]]


# Opening and publishing


def test_an_approved_reply_is_opened_posted_by_hand_and_recorded(
    ready, owner, first, session, account
):
    account()
    one, path, thread = ready(naming_product(1))
    assert owner.get(f"{path}/publishing").json() == {
        "is_publisher": True,
        "warnings": [],
        "published": None,
    }
    link = {"url": comment_link(thread)}
    assert refusal(owner.post(f"{path}/publish", json=link)) == "not_opened"

    opened = owner.post(f"{path}/open")
    assert opened.status_code == 200, opened.text
    assert opened.json() == {
        "text": naming_product(1),
        "thread_url": thread.url,
        "warnings": [],
    }
    assert owner.post(f"{path}/open").status_code == 200

    response = owner.post(f"{path}/publish", json=link)
    assert response.status_code == 201, response.text
    view = response.json()
    address = f"https://www.reddit.com/comments/{thread.external_id}/_/kx12ab/"
    assert (view["url"], view["status"], view["status_checked_at"]) == (address, "unknown", None)
    assert owner.get(f"{path}/publishing").json()["published"] == view
    assert one.workflow()["state"] == "tracked"

    row = session.scalars(select(PublishedReply)).one()
    assert (row.organization_id, row.thread_id) == (first.id, thread.id)
    assert (row.text, row.outcome, row.disclosure) == (
        naming_product(1),
        "needs_revision",  # what the approval copied
        DISCLOSURE,
    )
    assert (row.poster_name, row.reddit_username) == ("Mira", "mira_acme")
    assert (row.community, row.thread_title) == ("smallbusiness", "Support inbox tool?")
    assert (row.mentions_product, row.published_by_user_id) == (True, owner.user_id)
    delete_at = session.scalar(select(ThreadContent.delete_at))
    assert delete_at == row.published_at + timedelta(days=90)

    # Neither step can be repeated.
    assert refusal(owner.post(f"{path}/publish", json=link)) == "wrong_state"
    assert refusal(owner.post(f"{path}/open")) == "wrong_state"
    assert session.scalar(select(func.count(PublishedReply.id))) == 1


def test_only_a_comment_in_the_same_thread_is_accepted(ready, owner, session):
    one, path, thread = ready(words(1))
    owner.post(f"{path}/open")
    post = thread.external_id
    for url, code in (
        ("my reply", "malformed"),
        ("javascript:alert(1)", "malformed"),
        (f"https://reddit.com.example.com/comments/{post}/x/kx1/", "wrong_site"),
        ("https://www.reddit.com/r/smallbusiness/s/AbCdEf", "share_link"),
        (f"https://www.reddit.com/r/smallbusiness/comments/{post}/x/", "not_a_comment"),
        ("https://www.reddit.com/r/smallbusiness/comments/other1/x/kx1/", "other_thread"),
    ):
        response = owner.post(f"{path}/publish", json={"url": url})
        assert (response.status_code, response.json()["error"]["code"]) == (422, code)
    assert one.workflow()["state"] == "approved"
    assert session.scalar(select(func.count(PublishedReply.id))) == 0


def test_a_reply_that_may_not_be_posted_now_is_not_handed_out(ready, owner, session):
    _, path, _ = ready(words(1))
    session.execute(update(ThreadContent).values(post="Another question entirely?"))
    session.commit()
    response = owner.post(f"{path}/open")
    assert refusal(response) == "not_verified"
    assert words(1) not in response.text


def test_a_posted_reply_is_recorded_even_after_its_text_had_to_go(ready, owner, session):
    # Eight words in a row from the thread, so it goes with the thread's text.
    repeated = "Our shared support inbox is a mess every single Monday morning."
    _, path, thread = ready(f"{words(1)} {repeated}")
    owner.post(f"{path}/open")
    session.execute(delete(ThreadContent))
    session.commit()
    assert refusal(owner.post(f"{path}/open")) == "text_deleted"
    response = owner.post(f"{path}/publish", json={"url": comment_link(thread)})
    assert response.status_code == 201, response.text
    row = session.scalars(select(PublishedReply)).one()
    assert (row.text, len(row.fingerprint)) == (None, 64)


def test_a_reply_being_posted_cannot_change_until_it_is_recorded(ready, owner, session):
    one, path, thread = ready(words(1))
    owner.post(f"{path}/open")
    response = one.change(one.drafts()["own"], "revisions", text=words(2))
    assert refusal(response) == "being_posted"
    assert owner.post(f"{path}/publish", json={"url": comment_link(thread)}).status_code == 201


# Warnings


def test_warnings_about_the_account_never_block(ready, owner, account):
    account(age_days=3, karma=-5)
    _, path, _ = ready(words(1))
    assert warned(owner, path) == ["account_too_new", "low_karma"]
    opened = owner.post(f"{path}/open")
    assert opened.status_code == 200
    assert [one["code"] for one in opened.json()["warnings"]] == ["account_too_new", "low_karma"]


@pytest.mark.parametrize(
    ("numbers", "codes"),
    [
        ({"age_days": 30, "karma": 150}, []),
        ({"age_days": 29, "karma": 149}, ["account_too_new", "low_karma"]),
        ({"age_days": 0, "days_ago": 30}, []),  # it grew old enough meanwhile
        ({"days_ago": 31}, ["account_outdated"]),
        ({"karma": None}, ["account_not_entered"]),
    ],
)
def test_age_and_karma(ready, owner, account, numbers, codes):
    account(**numbers)
    _, path, _ = ready(words(1))
    assert warned(owner, path) == codes


def test_no_numbers_at_all(ready, owner, session):
    session.execute(
        update(Poster).values(account_age_days=None, account_karma=None, account_entered_on=None)
    )
    session.commit()
    _, path, _ = ready(words(1))
    assert warned(owner, path) == ["account_not_entered"]


def test_the_subreddits_own_minimums(desk, owner, first, account, add_policy):
    account(age_days=60, karma=200)
    one = desk()
    quotes = ["Self-promotion is fine if you say that you built it."]
    add_policy(
        first,
        min_account_age_days={"status": "stated", "value": 90, "quotes": quotes},
        min_karma={"status": "stated", "value": 500, "quotes": quotes},
    )
    path = f"{one.path}/requests/{one.approved(words(1))['id']}"
    assert warned(owner, path) == ["below_community_age", "below_community_karma"]


def test_an_unclear_minimum(desk, owner, first, account, add_policy):
    account()
    one = desk()
    quotes = ["Self-promotion is fine if you say that you built it."]
    add_policy(first, min_karma={"status": "unclear", "quotes": quotes})
    path = f"{one.path}/requests/{one.approved(words(1))['id']}"
    assert warned(owner, path) == ["community_minimum_unclear"]


def test_mostly_promotion(ready, owner, session, account, earlier):
    account()
    for names_it in (True, True, False):
        earlier(mentions_product=names_it)
    session.commit()
    _, naming, _ = ready(naming_product(1))
    _, plain, _ = ready(words(2))
    assert warned(owner, naming) == ["too_much_promotion"]
    assert warned(owner, plain) == []
    for _ in range(3):
        earlier()
    session.commit()
    assert warned(owner, naming) == []


def test_posting_too_fast(ready, owner, session, account, earlier):
    account()
    earlier(ago=timedelta(minutes=11))
    session.commit()
    _, path, _ = ready(words(1))
    assert warned(owner, path) == []
    earlier(ago=timedelta(minutes=9))
    session.commit()
    assert warned(owner, path) == ["posting_too_fast"]


# Who may do what


@pytest.mark.parametrize("role", list(Role))
def test_only_the_publisher_it_was_approved_for(ready, client_for, first, role):
    _, path, thread = ready(words(1))
    other = client_for(first, role)
    view = other.get(f"{path}/publishing")
    if role is Role.ANALYST:
        assert view.status_code == 403
    else:
        # The warnings are about somebody else's account.
        assert view.json() == {"is_publisher": False, "warnings": [], "published": None}
    assert other.post(f"{path}/open").status_code in (403, 409)
    response = other.post(f"{path}/publish", json={"url": comment_link(thread)})
    assert response.status_code == 403


def test_another_organization_reaches_nothing(
    ready, organizations, client_for, owner, session, earlier, add_thread
):
    one, path, thread = ready(words(1))
    owner.post(f"{path}/open")
    _, second = organizations
    outsider = client_for(second, Role.OWNER)
    own = f"/api/v1/organizations/{second.id}/threads"
    request = path.rsplit("/", 1)[-1]
    link = {"url": comment_link(thread)}
    for place in (
        path,
        f"{own}/{one.thread_id}/reply/requests/{request}",
        f"{own}/{add_thread(second)}/reply/requests/{request}",
    ):
        assert outsider.get(f"{place}/publishing").status_code == 404
        assert outsider.post(f"{place}/open").status_code == 404
        assert outsider.post(f"{place}/publish", json=link).status_code in (404, 422)
    assert one.workflow()["current"]["status"] == "approved"

    # Not even the database lets a row point across.
    for column, value in (
        ("thread_id", thread.id),
        ("approval_id", uuid.UUID(request)),
        ("poster_id", None),
    ):
        changes = {column: value} if value else {}
        with pytest.raises(IntegrityError, match="fk_published_replies"):
            earlier(organization_id=second.id, **changes)
        session.rollback()


# The record


def test_the_record_outlives_its_thread_but_not_its_organization(
    ready, owner, first, session, earlier
):
    _, path, thread = ready(words(1))
    external_id = thread.external_id
    owner.post(f"{path}/open")
    assert owner.post(f"{path}/publish", json={"url": comment_link(thread)}).status_code == 201
    session.execute(delete(Thread))
    session.commit()
    row = session.scalars(select(PublishedReply)).one()
    assert (row.thread_id, row.approval_id, row.text) == (None, None, words(1))
    assert row.organization_id == first.id
    assert session.scalar(select(func.count(ReplyApproval.id))) == 0
    # The same thread cannot get a second record.
    with pytest.raises(IntegrityError, match="uq_published_replies"):
        earlier(thread_external_id=external_id)
    session.rollback()

    session.execute(delete(Organization).where(Organization.id == first.id))
    session.commit()
    assert session.scalar(select(func.count(PublishedReply.id))) == 0


def test_what_was_posted_never_changes(owner, session, earlier, owner_engine):
    earlier()
    session.commit()
    for change in (
        "UPDATE published_replies SET text = 'Other'",
        "UPDATE published_replies SET published_at = now()",
        "DELETE FROM published_replies",
    ):
        with (
            owner_engine.connect() as connection,
            pytest.raises(DBAPIError, match="stays on record"),
        ):
            connection.execute(text(change))
    # What people find out later does.
    session.execute(update(PublishedReply).values(status="live", status_checked_at=func.now()))
    session.commit()
    with pytest.raises(IntegrityError, match="known_since_a_check"):
        session.execute(update(PublishedReply).values(status_checked_at=None))
