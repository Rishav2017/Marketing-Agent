import random
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import pytest
import test_replies as replies
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from test_replies import DISCLOSURE, MENTION, Studio

from reach_copilot.audit.models import AuditLog
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import JobContext
from reach_copilot.models import Organization, OrganizationMember, Poster, Role, User
from reach_copilot.notifications.models import Notification
from reach_copilot.organizations.access import load_access
from reach_copilot.platforms import Platform, get_adapter
from reach_copilot.replies import workflow
from reach_copilot.replies.approval_models import ReplyApproval, ReplyLimit
from reach_copilot.replies.approvals import STEPS, RequestStatus
from reach_copilot.replies.checks import PolicyAllowance, ReplyContext
from reach_copilot.replies.verification import fingerprint
from reach_copilot.tenancy import all_organizations_session, organization_session
from reach_copilot.threads.models import ThreadContent
from reach_copilot.threads.text_intake import delete_old_thread_text

# The Reply Studio's fixtures.
ai, first, owner = replies.ai, replies.first, replies.owner
add_policy, add_thread, add_fact = replies.add_policy, replies.add_thread, replies.add_fact
studio, prepared = replies.studio, replies.prepared

DAY = timedelta(days=1)
WORDS = [f"{a}{b}" for a in ("mar", "tel", "bro", "fin", "sul") for b in ("ka", "do", "ri", "nem")]


def words(seed):
    """A reply that shares no wording with one from another seed."""
    chosen = random.Random(seed).choices(WORDS, k=90)
    return " ".join(f"{word}{seed}" for word in chosen).capitalize() + "."


def naming_product(seed):
    return f"{words(seed)}\n\n{DISCLOSURE}\n\n{MENTION}"


class Desk(Studio):
    """A Studio whose person writes, submits and approves."""

    def __init__(self, client, organization, thread_id, context):
        super().__init__(client, organization, thread_id, context)
        self.thread_id = thread_id

    def by(self, client):
        return Desk(client, self.organization, self.thread_id, self.context)

    def write(self, body, *, verify=True):
        saved = self.client.post(f"{self.path}/drafts", json={"text": body})
        assert saved.status_code == 201, saved.text
        if verify:
            self.verify(saved.json())
        return saved.json()["draft_id"]

    def edit(self, body, *, verify=True):
        response = self.change(self.drafts()["own"], "revisions", text=body)
        assert response.status_code == 201, response.text
        if verify:
            self.verify(response.json())

    def verify_again(self):
        draft = self.drafts()["own"]
        response = self.client.post(f"{self.path}/drafts/{draft['id']}/verify")
        assert response.status_code == 202, response.text
        return self.run(replies.check_revision, response.json(), draft["revision"]["id"])

    def workflow(self):
        response = self.client.get(f"{self.path}/workflow")
        assert response.status_code == 200, response.text
        return response.json()

    def submit(self, draft_id=None, based_on=None):
        if draft_id is None:
            draft = self.drafts()["own"]
            draft_id, based_on = draft["id"], based_on or draft["revision"]["number"]
        body = {"draft_id": draft_id, "based_on": based_on}
        return self.client.post(f"{self.path}/requests", json=body)

    def request_id(self):
        return self.workflow()["current"]["id"]

    def approve(self, request_id=None):
        return self.client.post(f"{self.path}/requests/{request_id or self.request_id()}/approve")

    def send_back(self, comment="Name one drawback.", request_id=None):
        path = f"{self.path}/requests/{request_id or self.request_id()}/send-back"
        return self.client.post(path, json={"comment": comment})

    def approved(self, body):
        self.write(body)
        assert self.submit().status_code == 201
        response = self.approve()
        assert response.status_code == 200, response.text
        return response.json()["current"]


@pytest.fixture
def desk(app, engine, owner, ai, first, session, add_policy, add_thread):
    """Opens a new thread whose reply Mira, the owner, will post."""
    add_policy(first)
    context = JobContext(engine, app.state.broker)
    poster = session.scalar(select(Poster.id).where(Poster.organization_id == first.id))

    def open_thread():
        one = Desk(owner, first, add_thread(first), context)
        response = owner.patch(one.path, json={"poster_id": str(poster)})
        assert response.status_code == 200, response.text
        return one

    return open_thread


@pytest.fixture
def acting(database, first):
    """Calls the functions that task 6.7 uses, as the person signed in with a client."""

    def act(client, step, *args, **options):
        with all_organizations_session(database) as accounts:
            user = accounts.get_one(User, client.user_id)
        with organization_session(database, first.id) as session:
            access = load_access(session, first.id, user)
            result = step(access, *args, **options)
            session.commit()
            session.refresh(result)
            session.expunge(result)
            return result

    return act


@pytest.fixture
def publish(acting, owner):
    def publish(one):
        ids = one.thread_id, uuid.UUID(one.request_id())
        acting(owner, workflow.open_for_publishing, *ids)
        return acting(owner, workflow.mark_published, *ids, keep_text_for=90 * DAY)

    return publish


def refusal(response):
    assert response.status_code == 409, response.text
    return response.json()["error"]["code"]


def stopping(items):
    return [item["code"] for item in items]


# States


def test_a_reply_goes_through_every_state_in_order(desk, acting, owner, session):
    one = desk()
    assert one.workflow()["state"] == "discovered"

    draft_id = one.write(words(1), verify=False)
    view = one.workflow()
    assert view["state"] == view["drafts"][0]["state"] == "drafted"
    assert stopping(view["drafts"][0]["blocked_by"]) == ["not_verified"]
    assert refusal(one.submit()) == "not_verified"

    one.verify_again()
    view = one.workflow()
    assert (view["state"], view["drafts"][0]["blocked_by"]) == ("verified", [])

    response = one.submit()
    assert response.status_code == 201
    view = response.json()
    assert (view["state"], view["current"]["status"]) == ("pending_approval", "pending")
    assert (view["current"]["text"], view["current"]["blocked_by"]) == (None, [])
    ids = one.thread_id, uuid.UUID(view["current"]["id"])
    with pytest.raises(ApiError) as refused:
        acting(owner, workflow.mark_published, *ids, keep_text_for=DAY)
    assert refused.value.code == "wrong_state"

    view = one.approve().json()
    assert view["state"] == "approved"
    approved = view["current"]
    assert (approved["text"], approved["outcome"]) == (words(1), "pass")
    assert approved["poster"]["disclosure"] == DISCLOSURE
    assert approved["approved_by_email"] == approved["submitted_by_email"]

    # The text has to be handed out first, because that is where everything is checked again.
    with pytest.raises(ApiError) as refused:
        acting(owner, workflow.mark_published, *ids, keep_text_for=DAY)
    assert refused.value.code == "not_opened"
    acting(owner, workflow.open_for_publishing, *ids)
    published = acting(owner, workflow.mark_published, *ids, keep_text_for=30 * DAY)
    assert one.workflow()["state"] == "published"
    delete_at = session.scalar(select(ThreadContent.delete_at))
    assert delete_at == published.published_at + 30 * DAY
    acting(owner, workflow.start_tracking, *ids)
    assert one.workflow()["state"] == "tracked"

    entries = session.scalars(
        select(AuditLog).where(AuditLog.target_id == ids[1]).order_by(AuditLog.number)
    ).all()
    assert [entry.action for entry in entries] == [
        "reply_submitted",
        "reply_approved",
        "reply_opened",
        "reply_published",
    ]
    assert entries[1].details["draft_id"] == draft_id
    assert entries[1].details["fingerprint"] == entries[3].details["fingerprint"]
    assert all(words(1) not in str(entry.details) for entry in entries)


def test_the_ais_drafts_wait_for_the_persons_experience(studio, first):
    one = Desk(studio.client, first, studio.path.split("/")[-2], studio.context)
    assert one.workflow()["state"] == "discovered"
    studio.prepare()
    # The drafts still hold the slot for experience, which blocks them.
    view = one.workflow()
    assert view["state"] == "drafted"
    assert [stopping(draft["blocked_by"]) for draft in view["drafts"]] == [
        ["verification_blocked"]
    ] * 2


def test_research_alone_makes_a_thread_analyzed(studio, first, add_policy):
    add_policy(first, ai_content="banned")
    studio.prepare()
    one = Desk(studio.client, first, studio.path.split("/")[-2], studio.context)
    assert one.workflow()["state"] == "analyzed"


def test_no_step_can_be_skipped_or_repeated(desk):
    one = desk()
    one.write(words(1))
    assert one.approve(uuid.uuid4()).status_code == 404
    one.submit()
    request_id = one.request_id()
    assert refusal(one.submit()) == "already_submitted"
    assert one.approve().status_code == 200
    assert refusal(one.approve()) == "wrong_state"
    assert refusal(one.submit()) == "already_submitted"
    assert one.send_back().status_code == 200
    assert refusal(one.approve(request_id)) == "wrong_state"
    assert refusal(one.send_back(request_id=request_id)) == "wrong_state"


def test_every_step_has_a_permission_unless_it_only_ends_a_request():
    free = {to for (_, to), permission in STEPS.items() if permission is None}
    assert free == {RequestStatus.ENDED}


def test_a_blocked_or_unfinished_verification_cannot_be_submitted(desk, ai, session):
    one = desk()
    one.write(MENTION)  # names the product without the disclosure
    assert refusal(one.submit()) == "verification_blocked"
    ai.answers[replies.Judgement] = [replies.LLMError("down", model="test-model")]
    one.edit(words(1))
    assert refusal(one.submit()) == "not_checked"
    down = select(Notification.payload).where(Notification.kind == "integration_failed")
    assert session.scalars(down).all() == [{"service": "ai"}]


# Approval


def test_only_the_version_the_person_saw_can_be_submitted(desk):
    one = desk()
    one.write(words(1))
    one.edit(words(2))
    assert refusal(one.submit(based_on=1)) == "draft_changed"
    assert one.submit().status_code == 201


@pytest.mark.parametrize("approved", [False, True])
def test_an_edit_ends_the_request(desk, approved, session):
    one = desk()
    one.write(words(1))
    one.submit()
    request_id = one.request_id()
    if approved:
        one.approve()
    one.edit(words(2))

    view = one.workflow()
    assert (view["state"], view["current"]) == ("verified", None)
    closed = view["last_closed"]
    assert (closed["id"], closed["status"], closed["end_reason"]) == (request_id, "ended", "edited")
    # What was approved stays on record.
    assert closed["text"] == (words(1) if approved else None)
    assert refusal(one.approve(request_id)) == "wrong_state"
    entry = session.scalar(select(AuditLog).where(AuditLog.action == "reply_request_ended"))
    assert entry.details["was"] == ("approved" if approved else "pending")
    assert entry.actor_user_id == one.client.user_id
    assert one.submit().status_code == 201


def test_a_rewrite_by_the_ai_ends_the_approval(prepared, first, acting):
    one = Desk(prepared.client, first, prepared.path.split("/")[-2], prepared.context)
    draft = one.drafts()["answer"]
    response = one.change(draft, "revisions", text=words(1))
    one.verify(response.json())
    assert one.submit(draft["id"], 2).status_code == 201
    # Another draft of the same thread leaves it alone, but cannot be submitted as well.
    other = one.drafts()["comparison"]
    one.change(other, "revisions", text=words(2))
    assert one.workflow()["state"] == "pending_approval"
    assert refusal(one.submit(other["id"], 2)) == "already_submitted"

    assert one.approve().status_code == 200
    one.rewrite(one.drafts()["answer"], "regenerate")
    assert one.workflow()["last_closed"]["end_reason"] == "edited"


def test_a_changed_policy_poster_or_thread_needs_a_new_verification(
    desk, add_policy, first, session, owner, acting
):
    one = desk()
    one.write(words(1))
    one.submit()

    def change_policy():
        add_policy(first, links={"value": "banned", "quotes": []})

    def change_disclosure():
        session.execute(update(Poster).values(disclosure="I work for Acme Labs."))
        session.commit()

    def change_text():
        session.execute(update(ThreadContent).values(post="Another question entirely?"))
        session.commit()

    for change, expected in [
        (change_policy, "verification_outdated"),
        (change_disclosure, "verification_outdated"),
        (change_text, "not_verified"),
    ]:
        change()
        assert refusal(one.approve()) == expected
        assert stopping(one.workflow()["current"]["blocked_by"]) == [expected]
        one.verify_again()
    assert one.approve().status_code == 200

    # The same holds for posting what was approved.
    ids = one.thread_id, uuid.UUID(one.request_id())
    add_policy(first)
    with pytest.raises(ApiError) as refused:
        acting(owner, workflow.open_for_publishing, *ids)
    assert refused.value.code == "verification_outdated"
    one.verify_again()
    acting(owner, workflow.open_for_publishing, *ids)
    session.execute(update(Poster).values(reddit_username="mira_new"))
    session.commit()
    with pytest.raises(ApiError) as refused:
        acting(owner, workflow.open_for_publishing, *ids)
    assert refused.value.code == "poster_changed"


def test_a_poster_is_needed(desk, owner, session):
    one = desk()
    one.write(words(1))
    owner.patch(one.path, json={"poster_id": None})
    one.verify_again()
    assert refusal(one.submit()) == "missing_poster"
    assert one.workflow()["daily_limit"] is None


def test_another_poster_ends_an_approval(desk, owner):
    one = desk()
    one.approved(words(1))
    owner.patch(one.path, json={"in_promotional_thread": False})
    assert one.workflow()["state"] == "approved"
    owner.patch(one.path, json={"poster_id": None})
    assert one.workflow()["last_closed"]["end_reason"] == "poster_changed"


def test_dismissing_the_thread_ends_the_request_and_forgets_the_threads_words(
    desk, owner, first, session
):
    one = desk()
    text_with_quote = f"{replies.POST}\n\n{words(1)}"
    one.approved(text_with_quote)
    path = f"/api/v1/organizations/{first.id}/threads/{one.thread_id}"
    assert owner.patch(path, json={"status": "dismissed"}).status_code == 200
    assert one.drafts()["own"]["revision"]["text"] is None
    closed = one.workflow()["last_closed"]
    assert (closed["end_reason"], closed["text"]) == ("thread_dismissed", None)
    # Who approved what is still known.
    row = session.scalars(select(ReplyApproval)).one()
    assert row.fingerprint == fingerprint(text_with_quote)
    assert (row.outcome, row.approved_by_user_id) == ("pass", owner.user_id)
    assert refusal(one.submit()) == "text_deleted"


def test_deleted_thread_text_leaves_only_what_does_not_repeat_it_or_was_published(
    desk, publish, session
):
    """Whoever deletes it: here the daily cleanup."""
    quoting, own_words, published = desk(), desk(), desk()
    quoting.approved(f"{replies.POST}\n\n{words(1)}")
    own_words.approved(words(2))
    public = f"{words(3)}\n\n{replies.POST}"
    published.approved(public)
    publish(published)
    # An approval that is over loses its copy as well.
    quoting.send_back()
    session.execute(update(ThreadContent).values(delete_at=func.now() - DAY))
    session.commit()
    delete_old_thread_text.run(quoting.context, "today")

    assert quoting.workflow()["last_closed"]["text"] is None
    assert own_words.workflow()["current"]["text"] == words(2)
    assert published.workflow()["current"]["text"] == public


def test_a_reply_that_is_being_posted_cannot_change(
    prepared, first, acting, session, owner, owner_engine
):
    one = Desk(prepared.client, first, uuid.UUID(prepared.path.split("/")[-2]), prepared.context)
    one.verify(one.change(one.drafts()["answer"], "revisions", text=words(1)).json())
    draft = one.drafts()["answer"]
    one.submit(draft["id"], 2)
    one.approve()
    thread = f"/api/v1/organizations/{first.id}/threads/{one.thread_id}"

    # The AI started before the publisher opened the reply, and finishes after.
    body = {"action": "shorten", "tone": None, "based_on": 2}
    started = one.client.post(f"{one.path}/drafts/{draft['id']}/rewrite", json=body).json()
    acting(owner, workflow.open_for_publishing, one.thread_id, uuid.UUID(one.request_id()))
    run = one.run(replies.rewrite_draft, started, draft["id"], 2, "shorten", None)
    assert (run["status"], run["error"]["code"]) == ("failed", "being_posted")

    def changes():
        yield one.change(draft, "revisions", text=words(2))
        yield one.change(draft, "experience", text="I did this last year.")
        yield one.change(draft, "rewrite", action="shorten", tone=None)
        yield one.client.post(f"{one.path}/prepare")
        yield owner.patch(one.path, json={"poster_id": None})
        yield owner.patch(thread, json={"status": "dismissed"})

    assert [refusal(response) for response in changes()] == ["being_posted"] * 6
    assert one.workflow()["state"] == "approved"
    assert session.scalar(select(func.count(ThreadContent.id))) == 1
    # Another draft of the thread is free, and so is keeping the same poster.
    assert one.change(one.drafts()["comparison"], "revisions", text=words(3)).status_code == 201
    same = one.view()["poster"]["id"]
    assert owner.patch(one.path, json={"poster_id": same}).status_code == 200

    # Opened on an earlier day, it blocks nothing.
    with owner_engine.begin() as connection:
        connection.execute(text("UPDATE reply_approvals SET opened_at = now() - interval '1 day'"))
    assert one.change(draft, "revisions", text=words(2)).status_code == 201
    assert one.workflow()["last_closed"]["end_reason"] == "edited"


def test_a_reply_that_is_being_posted_can_be_sent_back(desk, acting, owner):
    one = desk()
    one.approved(words(1))
    acting(owner, workflow.open_for_publishing, one.thread_id, uuid.UUID(one.request_id()))
    assert one.send_back().status_code == 200
    one.edit(words(2))
    assert one.submit().status_code == 201


def test_sending_back_needs_a_comment_and_the_author_can_try_again(desk):
    one = desk()
    one.write(words(1))
    one.submit()
    assert one.send_back(comment="  ").status_code == 422
    view = one.send_back("Too long.").json()
    assert (view["state"], view["current"]) == ("verified", None)
    assert (view["last_closed"]["comment"], view["last_closed"]["status"]) == (
        "Too long.",
        "sent_back",
    )
    assert one.submit().status_code == 201
    page = one.client.get(f"{one.path}/requests?page_size=1").json()
    assert (page["total"], page["items"][0]["status"]) == (2, "pending")


def test_the_right_people_are_told(desk, client_for, first, session):
    one = desk()
    reviewer = client_for(first, Role.REVIEWER)
    client_for(first, Role.ADMIN)
    client_for(first, Role.PUBLISHER)

    def told(kind):
        return set(session.scalars(select(Notification.user_id).where(Notification.kind == kind)))

    theirs = one.by(reviewer)
    theirs.write(words(1))
    theirs.submit()
    # Everyone who may approve, except the person who submitted it.
    assert told("approval_pending") == {one.client.user_id}
    one.send_back()
    assert told("reply_sent_back") == {reviewer.user_id}
    theirs.submit()
    theirs.approve()
    assert told("reply_approved") == {one.client.user_id}


# The daily limit


def test_replies_naming_the_product_are_limited_per_day(desk, publish, owner, first):
    limit = f"/api/v1/organizations/{first.id}/reply-limit"
    assert owner.get(limit).json() == {"daily_product_replies": 3, "default": 3}
    assert owner.put(limit, json={"daily_product_replies": 2}).status_code == 200
    one, two, three, plain = desk(), desk(), desk(), desk()
    assert one.approved(naming_product(1))["mentions_product"] is True
    publish(one)
    two.approved(naming_product(2))
    three.write(naming_product(3))
    three.submit()
    view = three.workflow()
    assert stopping(view["current"]["blocked_by"]) == ["daily_limit"]
    counted = {key: view["daily_limit"][key] for key in ("limit", "published_today", "waiting")}
    assert counted == {"limit": 2, "published_today": 1, "waiting": 1}
    assert view["daily_limit"]["remaining"] == 0
    assert refusal(three.approve()) == "daily_limit"
    # Naming nothing is not limited.
    assert plain.approved(words(4))["mentions_product"] is False

    # Taking an approval back makes room.
    assert two.send_back().status_code == 200
    assert three.approve().status_code == 200


def test_yesterdays_replies_do_not_count(desk, publish, owner, first, owner_engine):
    owner.put(f"/api/v1/organizations/{first.id}/reply-limit", json={"daily_product_replies": 1})
    one, two = desk(), desk()
    one.approved(naming_product(1))
    publish(one)
    two.write(naming_product(2))
    two.submit()
    assert refusal(two.approve()) == "daily_limit"
    with owner_engine.begin() as connection:
        connection.execute(text("ALTER TABLE reply_approvals DISABLE TRIGGER refuse_change"))
        connection.execute(
            text(
                "UPDATE reply_approvals SET published_at = now() - interval '1 day'"
                " WHERE published_at IS NOT NULL"
            )
        )
        connection.execute(text("ALTER TABLE reply_approvals ENABLE TRIGGER refuse_change"))
    assert two.approve().status_code == 200


def test_a_lowered_limit_counts_again_before_posting(desk, acting, owner, first):
    one, two = desk(), desk()
    one.approved(naming_product(1))
    two.approved(naming_product(2))
    owner.put(f"/api/v1/organizations/{first.id}/reply-limit", json={"daily_product_replies": 1})
    acting(owner, workflow.open_for_publishing, one.thread_id, uuid.UUID(one.request_id()))
    with pytest.raises(ApiError) as refused:
        acting(owner, workflow.open_for_publishing, two.thread_id, uuid.UUID(two.request_id()))
    assert refused.value.code == "daily_limit"
    # The first one may be opened again, and be marked as published.
    acting(owner, workflow.open_for_publishing, one.thread_id, uuid.UUID(one.request_id()))


def test_two_approvals_at_once_cannot_pass_the_limit(desk, owner, first):
    owner.put(f"/api/v1/organizations/{first.id}/reply-limit", json={"daily_product_replies": 1})
    both = [desk(), desk()]
    for seed, one in enumerate(both):
        one.write(naming_product(seed))
        one.submit()
    ids = [one.request_id() for one in both]
    with ThreadPoolExecutor(2) as pool:
        answers = list(pool.map(lambda pair: pair[0].approve(pair[1]), zip(both, ids, strict=True)))
    assert sorted(answer.status_code for answer in answers) == [200, 409]


@pytest.mark.parametrize("limit", [-1, 21, "3", None])
def test_the_limit_must_be_sensible(owner, first, limit):
    response = owner.put(
        f"/api/v1/organizations/{first.id}/reply-limit", json={"daily_product_replies": limit}
    )
    assert response.status_code == 422


def test_a_limit_someone_else_changed_is_not_overwritten(owner, first):
    limit = f"/api/v1/organizations/{first.id}/reply-limit"
    assert owner.put(limit, json={"daily_product_replies": 5, "based_on": 3}).status_code == 200
    late = owner.put(limit, json={"daily_product_replies": 1, "based_on": 3})
    assert (late.status_code, late.json()["error"]["code"]) == (409, "limit_changed")
    assert owner.get(limit).json() == {"daily_product_replies": 5, "default": 3}
    assert owner.put(limit, json={"daily_product_replies": 1, "based_on": 5}).status_code == 200


@pytest.mark.parametrize(
    ("reply", "counts"),
    [
        ("Zentro does this.", True),
        ("See zentro.com for it.", True),
        ("I work on Zentro at Acme Labs. A shared inbox is enough.", False),
        ("I work on Zentro at Acme Labs. Zentro does this.", True),
        ("Acme Labs had this problem too.", False),
    ],
)
def test_what_counts_as_naming_the_product(reply, counts):
    context = ReplyContext(
        limits=get_adapter(Platform.REDDIT).draft_limits,
        policy=PolicyAllowance(),
        product_names=["Zentro"],
        product_aliases=[],
        company_name="Acme Labs",
        disclosure="I work on Zentro at Acme Labs.",
    )
    assert workflow.names_product(reply, context) is counts


# Duplicates


def test_a_near_copy_of_an_approved_reply_is_refused(desk, ai):
    one, two = desk(), desk()
    # Both were verified and submitted before either was approved.
    for each in (one, two):
        each.write(words(1))
        each.submit()
    assert one.approve().status_code == 200
    assert refusal(two.approve()) == "too_similar"
    assert stopping(two.workflow()["current"]["blocked_by"]) == ["too_similar"]
    # A new verification finds it as well.
    two.verify_again()
    assert refusal(two.approve()) == "verification_blocked"
    # An approval that was taken back was never posted, so it no longer counts.
    one.send_back()
    two.verify_again()
    assert two.approve().status_code == 200


def test_a_thread_has_only_one_published_reply(desk, publish, session, first):
    one = desk()
    one.approved(words(1))
    published = publish(one)
    one.edit(words(2))
    assert one.workflow()["state"] == "published"
    assert refusal(one.submit()) == "already_published"
    assert refusal(one.send_back()) == "wrong_state"

    # The database refuses it too.
    copy = {
        column.key: getattr(published, column.key)
        for column in ReplyApproval.__table__.columns
        if column.key not in ("id", "status", "published_at", "created_at", "updated_at")
    }
    session.add(ReplyApproval(id=uuid.uuid4(), status="approved", **copy))
    with pytest.raises(IntegrityError, match="uq_reply_approvals_current"):
        session.flush()


def test_an_approved_copy_never_changes(desk, owner_engine):
    one = desk()
    one.approved(words(1))
    for statement in (
        "UPDATE reply_approvals SET text = 'other'",
        "UPDATE reply_approvals SET approved_by_user_id = gen_random_uuid()",
        "DELETE FROM reply_approvals",
    ):
        with pytest.raises(DBAPIError, match="never changes"), owner_engine.begin() as connection:
            connection.execute(text(statement))


# People


@pytest.mark.parametrize("role", list(Role))
def test_what_each_role_may_do(desk, client_for, first, role):
    one = desk()
    one.write(words(1))
    draft = one.drafts()["own"]["id"]
    theirs = one.by(client_for(first, role))
    edits = role in (Role.OWNER, Role.REVIEWER)
    assert theirs.client.get(f"{one.path}/workflow").status_code == (
        403 if role is Role.ANALYST else 200
    )
    body = {"draft_id": draft, "based_on": 1}
    submitted = theirs.client.post(f"{one.path}/requests", json=body)
    assert submitted.status_code == (201 if edits else 403)
    if not edits:
        one.submit()
    request_id = one.request_id()
    assert theirs.approve(request_id).status_code == (200 if edits else 403)
    assert theirs.send_back(request_id=request_id).status_code == (200 if edits else 403)
    limit = theirs.client.put(
        f"/api/v1/organizations/{first.id}/reply-limit", json={"daily_product_replies": 5}
    )
    assert limit.status_code == (200 if role in (Role.OWNER, Role.ADMIN) else 403)


def test_only_the_approved_publisher_can_post(desk, acting, client_for, first, session):
    one = desk()
    one.approved(words(1))
    ids = one.thread_id, uuid.UUID(one.request_id())
    reviewer, publisher = client_for(first, Role.REVIEWER), client_for(first, Role.PUBLISHER)

    def refused(client, step, **options):
        with pytest.raises(ApiError) as error:
            acting(client, step, *ids, **options)
        return error.value.code

    assert refused(reviewer, workflow.open_for_publishing) == "not_allowed"
    assert refused(publisher, workflow.open_for_publishing) == "cannot_post"
    session.add(
        Poster(
            organization_id=first.id,
            user_id=publisher.user_id,
            name="Leo",
            reddit_username="leo_acme",
            disclosure=DISCLOSURE,
            account_entered_on=date(2026, 12, 1),
            account_age_days=1,
        )
    )
    session.commit()
    assert refused(publisher, workflow.open_for_publishing) == "not_the_publisher"
    assert refused(publisher, workflow.mark_published, keep_text_for=DAY) == "not_the_publisher"


def test_another_organization_cannot_read_or_change_anything(
    desk, organizations, client_for, session, add_thread
):
    one = desk()
    one.write(words(1))
    one.submit()
    request_id = one.request_id()
    _, second = organizations
    outsider = client_for(second, Role.OWNER)
    draft = one.drafts()["own"]["id"]
    body = {"draft_id": draft, "based_on": 1}
    own = f"/api/v1/organizations/{second.id}"
    # Through the first organization's address, through their own, and with their own thread.
    their_thread = f"{own}/threads/{add_thread(second)}/reply"
    for path in (one.path, f"{own}/threads/{one.thread_id}/reply", their_thread):
        assert outsider.post(f"{path}/requests", json=body).status_code == 404
        for step, content in (("approve", None), ("send-back", {"comment": "No."})):
            response = outsider.post(f"{path}/requests/{request_id}/{step}", json=content)
            assert response.status_code == 404
        if path != their_thread:
            assert outsider.get(f"{path}/workflow").status_code == 404
            assert outsider.get(f"{path}/requests").status_code == 404
    first_path = f"/api/v1/organizations/{one.organization.id}"
    for ending in ("reply-requests", "reply-limit"):
        assert outsider.get(f"{first_path}/{ending}").status_code == 404
    limit = {"daily_product_replies": 9}
    assert outsider.put(f"{first_path}/reply-limit", json=limit).status_code == 404
    assert outsider.get(f"{own}/reply-requests").json()["total"] == 0
    assert outsider.put(f"{own}/reply-limit", json=limit).status_code == 200
    assert one.client.get(f"{first_path}/reply-limit").json()["daily_product_replies"] == 3
    assert one.workflow()["current"]["status"] == "pending"

    # Not even the database lets a row point across.
    row = session.scalars(select(ReplyApproval)).one()
    session.add(
        ReplyApproval(
            organization_id=second.id,
            project_id=row.project_id,
            draft_id=row.draft_id,
            revision_id=row.revision_id,
            status="pending",
            submitted_by_user_id=outsider.user_id,
        )
    )
    with pytest.raises(IntegrityError, match="fk_reply_approvals"):
        session.flush()


def test_the_queue_lists_requests_by_status(desk, owner, first):
    one, two = desk(), desk()
    one.approved(words(1))
    two.write(words(2))
    two.submit()
    path = f"/api/v1/organizations/{first.id}/reply-requests"
    page = owner.get(path).json()
    assert [item["status"] for item in page["items"]] == ["pending", "approved"]
    page = owner.get(f"{path}?status=pending").json()
    assert (page["total"], page["items"][0]["thread_id"]) == (1, str(two.thread_id))
    assert page["items"][0]["thread_title"] == "Support inbox tool?"
    page = owner.get(f"{path}?status=approved&status=pending&page_size=1&page=2").json()
    assert (page["total"], page["items"][0]["poster_name"]) == (2, "Mira")


def test_everything_goes_with_the_organization_and_stays_without_the_person(
    desk, owner, first, session
):
    one = desk()
    one.approved(f"{replies.POST}\n\n{words(1)}")
    owner.put(f"/api/v1/organizations/{first.id}/reply-limit", json={"daily_product_replies": 1})
    session.execute(delete(OrganizationMember).where(OrganizationMember.user_id == owner.user_id))
    session.execute(delete(User).where(User.id == owner.user_id))
    session.commit()
    assert session.scalar(select(ReplyApproval.approved_by_user_id)) == owner.user_id
    session.execute(delete(Organization).where(Organization.id == first.id))
    session.commit()
    for table in (ReplyApproval, ReplyLimit):
        assert session.scalar(select(func.count(table.id))) == 0
