import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import pytest
from dramatiq import Worker
from dramatiq.brokers.stub import StubBroker
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from reach_copilot.audit.models import AuditLog
from reach_copilot.jobs.broker import job_middleware
from reach_copilot.jobs.job import QUEUE, JobContext, declare_jobs
from reach_copilot.jobs.worker import JOBS
from reach_copilot.models import Role, User
from reach_copilot.notifications.models import Notification
from reach_copilot.policies import Outcome, PolicyProposal, ReplyMode, reply_terms
from reach_copilot.policies.ai import INSTRUCTIONS, POLICY_PROMPT_VERSION
from reach_copilot.policies.jobs import propose_policy
from reach_copilot.policies.models import PolicyVersion, SavedProposal
from reach_copilot.policies.recommend import POLICY_RULES_VERSION
from reach_copilot.policies.service import current_policy
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeLLMClient
from reach_copilot.providers.llm import LLM, Purpose

PROMOTION = "Self-promotion is fine in comments."
CONDITION = "Say that you built it."
AI = "AI help with writing is okay."
RULES = f"{PROMOTION}\n{CONDITION}\n{AI}\nWe moderate carefully."


def says(value, *quotes):
    return {"value": value, "quotes": list(quotes)}


ANSWER = PolicyProposal.model_validate(
    {
        "strictness": says("moderate", "We moderate carefully."),
        "outcome": says("mention_allowed", PROMOTION),
        "mention_conditions": [{"text": "Say you built it.", "quote": CONDITION}],
        "self_promotion_limits": [],
        "promotional_thread": None,
        "ai_content": says("allowed", AI),
        "disclosure": says("not_stated"),
        "disclosure_details": [],
        "links": says("unclear"),
        "link_conditions": [],
        "min_account_age_days": says(None),
        "min_karma": says(None),
    }
)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/policies{rest}"


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def owner(client_for, first):
    return client_for(first, Role.OWNER)


@pytest.fixture
def ai(monkeypatch):
    """Scripts the AI's answers. Returns the client, which remembers the requests."""

    def script(*replies):
        client = FakeLLMClient(replies)
        llm = LLM(client, default_model="other", models={Purpose.POLICY: "policy-model"})
        monkeypatch.setattr("reach_copilot.policies.jobs.build_llm", lambda settings: llm)
        return client

    script(*[ANSWER] * 5)
    return script


@pytest.fixture
def propose(app, engine, ai):
    """Paste rules and, unless told otherwise, run the job that reads them."""

    def start(client, organization, subreddit="saas", rules=RULES, *, read=True):
        response = client.post(
            path(organization, f"/{subreddit}/proposals"), json={"rules_text": rules}
        )
        assert response.status_code == 202, response.text
        proposal = response.json()
        if not read:
            return proposal
        context = JobContext(engine, app.state.broker)
        propose_policy.run(context, str(organization.id), proposal["id"])
        address = path(organization, f"/{proposal['subreddit']}/proposals/{proposal['id']}")
        return client.get(address).json()

    return start


def confirm(client, organization, proposal, *, version=0, notes=None, **changes):
    return client.post(
        path(organization, f"/{proposal['subreddit']}/proposals/{proposal['id']}/confirm"),
        json={
            "version": version,
            "policy": proposal["recommendation"]["policy"] | changes,
            "notes": notes or {},
        },
    )


def overview(client, organization, **params):
    response = client.get(path(organization), params=params)
    assert response.status_code == 200, response.text
    return {item["subreddit"]: item for item in response.json()["items"]}


# Proposing


def test_the_worker_turns_pasted_rules_into_a_recommendation(
    app, engine, redis_client, owner, first, ai
):
    client = ai(ANSWER)
    broker = app.state.broker = StubBroker(middleware=job_middleware(redis_client))
    declare_jobs(broker, engine, JOBS)
    started = owner.post(path(first, "/SaaS/proposals"), json={"rules_text": RULES}).json()
    assert (started["status"], started["subreddit"]) == ("pending", "saas")
    assert started["recommendation"] is None

    worker = Worker(broker, worker_timeout=20)
    worker.start()
    try:
        broker.join(QUEUE, timeout=10_000)
    finally:
        worker.stop()

    proposal = owner.get(path(first, f"/saas/proposals/{started['id']}")).json()
    assert (proposal["status"], proposal["rules_text"]) == ("ready", RULES)
    assert proposal["recommendation"]["policy"]["outcome"] == says("mention_allowed", PROMOTION)
    assert (proposal["model"], proposal["prompt_version"]) == (
        "policy-model",
        POLICY_PROMPT_VERSION,
    )
    assert proposal["recommendation"]["rules_version"] == POLICY_RULES_VERSION
    # The rules are kept apart from our instructions.
    [request] = client.requests
    assert (request.instructions, request.untrusted_content) == (INSTRUCTIONS, RULES)
    assert "A month is 30 days and a year is 365" in request.instructions


@pytest.mark.parametrize(
    "failure", [ProviderError("llm", "secret detail"), RuntimeError("secret detail")]
)
def test_after_an_ai_failure_an_admin_can_write_the_policy(
    client_for, owner, first, propose, ai, failure, session
):
    ai(failure)
    proposal = propose(owner, first)
    assert proposal["status"] == "failed"
    assert "secret" not in str(proposal)
    assert "by hand" in proposal["message"]
    down = select(Notification.payload).where(Notification.kind == "integration_failed")
    is_outage = isinstance(failure, ProviderError)  # and not a mistake of ours
    assert session.scalars(down).all() == ([{"service": "ai"}] if is_outage else [])
    assert proposal["model"] is None
    assert proposal["recommendation"]["policy"]["outcome"]["value"] == "help_only"

    admin = client_for(first, Role.ADMIN)
    saved = confirm(
        admin,
        first,
        proposal,
        outcome=says("mention_allowed", PROMOTION),
        mention_conditions=[{"text": "Say you built it.", "quote": CONDITION}],
        notes={"outcome": "The rules say so plainly."},
    )
    assert saved.status_code == 201, saved.text


def test_rules_that_are_blank_need_no_ai(owner, first, propose, ai):
    client = ai()
    proposal = propose(owner, first, rules=" \n")
    assert (proposal["status"], proposal["model"]) == ("ready", None)
    assert client.requests == []
    assert proposal["recommendation"]["policy"]["ai_content"]["value"] == "unclear"


def test_running_the_job_again_changes_nothing(app, engine, owner, first, propose, ai):
    client = ai(ANSWER)
    proposal = propose(owner, first)
    propose_policy.run(JobContext(engine, app.state.broker), str(first.id), proposal["id"])
    assert len(client.requests) == 1


def test_sending_the_same_rules_twice_starts_one_proposal(owner, first, propose):
    started = propose(owner, first, read=False)
    assert propose(owner, first, read=False)["id"] == started["id"]
    assert propose(owner, first, rules="Be kind.", read=False)["id"] != started["id"]


@pytest.mark.parametrize(
    ("subreddit", "rules"), [("no spaces", RULES), ("saas", "a\0b"), ("saas", "a" * 40_001)]
)
def test_bad_input_is_refused(owner, first, subreddit, rules):
    response = owner.post(path(first, f"/{subreddit}/proposals"), json={"rules_text": rules})
    assert response.status_code == 422


# Confirming


def test_a_confirmed_policy_is_in_force_and_logged(
    client_for, owner, first, propose, session, session_for
):
    proposal = propose(owner, first)
    assert current_policy(session_for(first), "saas") is None
    admin = client_for(first, Role.ADMIN)
    saved = confirm(
        admin,
        first,
        proposal,
        links=says("allowed"),
        notes={"links": "A moderator told us."},
    )
    assert saved.status_code == 201, saved.text
    email = session.scalar(select(User.email).where(User.id == admin.user_id))
    assert (saved.json()["version"], saved.json()["confirmed_by"]) == (1, email)

    policy = current_policy(session_for(first), "SaaS")
    assert policy.policy.outcome.value is Outcome.MENTION_ALLOWED
    assert (policy.rules_text, policy.notes) == (RULES, {"links": "A moderator told us."})
    assert reply_terms(policy, in_promotional_thread=False).mode is ReplyMode.DRAFT

    entry = session.scalars(select(AuditLog)).one()
    assert (entry.action, entry.actor_user_id) == ("policy_confirmed", admin.user_id)
    assert str(entry.target_id) == str(session.scalar(select(PolicyVersion.id)))
    assert entry.details == {
        "subreddit": "saas",
        "version": 1,
        "outcome": "mention_allowed",
        "loosened": ["links"],
    }


def test_problems_come_back_for_each_topic(owner, first, propose, session):
    proposal = propose(owner, first)
    refused = confirm(
        owner,
        first,
        proposal,
        links=says("allowed"),
        strictness=says("high", "We never wrote this."),
        # Without its quote, this permission needs a note, although it was recommended.
        ai_content=says("allowed"),
    )
    assert refused.status_code == 422
    fields = {field["field"] for field in refused.json()["error"]["fields"]}
    assert fields == {"policy.links", "policy.strictness", "policy.ai_content"}
    assert session.scalars(select(PolicyVersion)).all() == []
    assert session.scalars(select(AuditLog)).all() == []


def test_when_two_admins_confirm_at_once_one_gets_409(client_for, owner, first, propose, session):
    proposal = propose(owner, first)
    admins = [client_for(first, Role.ADMIN) for _ in range(4)]
    with ThreadPoolExecutor() as pool:
        responses = list(pool.map(lambda admin: confirm(admin, first, proposal), admins))
    assert sorted(response.status_code for response in responses) == [201, 409, 409, 409]
    codes = {response.json()["error"]["code"] for response in responses if response.is_error}
    assert codes == {"policy_changed"}
    assert len(session.scalars(select(PolicyVersion)).all()) == 1
    assert len(session.scalars(select(AuditLog)).all()) == 1


def test_only_the_newest_finished_proposal_can_be_confirmed(owner, first, propose, session):
    old = propose(owner, first)
    waiting = propose(owner, first, rules="Be kind.", read=False)
    assert confirm(owner, first, old).json()["error"]["code"] == "proposal_replaced"
    waiting["recommendation"] = old["recommendation"]
    assert confirm(owner, first, waiting).json()["error"]["code"] == "proposal_not_ready"

    ready = propose(owner, first, "sales")
    session.execute(
        update(SavedProposal)
        .values(rules_version=0)
        .where(SavedProposal.id == uuid.UUID(ready["id"]))
    )
    session.commit()
    assert confirm(owner, first, ready).json()["error"]["code"] == "proposal_outdated"


def test_history_keeps_every_version(owner, first, propose, session_for):
    proposal = propose(owner, first)
    assert confirm(owner, first, proposal).status_code == 201
    # A re-check of the same rules, this time stricter.
    again = confirm(owner, first, proposal, version=1, outcome=says("help_only"))
    assert again.json()["version"] == 2

    history = owner.get(path(first, "/saas/versions")).json()
    assert [(item["version"], item["outcome"]) for item in history["items"]] == [
        (2, "help_only"),
        (1, "mention_allowed"),
    ]
    assert history["total"] == 2
    page = owner.get(path(first, "/saas/versions"), params={"page": 2, "page_size": 1}).json()
    assert [item["version"] for item in page["items"]] == [1]
    old = owner.get(path(first, "/saas/versions/1")).json()
    assert old["policy"]["outcome"] == says("mention_allowed", PROMOTION)
    assert old["rules_text"] == RULES
    assert owner.get(path(first, "/saas/versions/3")).status_code == 404
    assert owner.get(path(first, "/saas")).json()["current"]["version"] == 2
    assert current_policy(session_for(first), "saas").policy.outcome.value is Outcome.HELP_ONLY


def test_the_database_refuses_to_change_a_confirmed_version(owner, first, propose, session_for):
    confirm(owner, first, propose(owner, first))
    for statement in (update(PolicyVersion).values(version=9), delete(PolicyVersion)):
        session = session_for(first)
        with pytest.raises(DBAPIError, match="never change"):
            session.execute(statement)
        session.rollback()


def test_deleting_the_approver_keeps_the_version(client_for, owner, first, propose, session):
    admin = client_for(first, Role.ADMIN)
    confirm(admin, first, propose(owner, first))
    session.execute(delete(User).where(User.id == admin.user_id))
    session.commit()
    [item] = owner.get(path(first, "/saas/versions")).json()["items"]
    assert (item["version"], item["confirmed_by"]) == (1, None)


# The overview


def test_the_overview_shows_each_state(app, owner, first, propose):
    address = f"/api/v1/organizations/{first.id}/subreddits"
    owner.post(address, json={"items": ["alpha", "beta", "gamma"]})
    waiting = propose(owner, first, "beta", read=False)
    confirm(owner, first, propose(owner, first, "gamma"))

    shown = overview(owner, first)
    assert [(name, item["state"]) for name, item in shown.items()] == [
        ("alpha", "none"),
        ("beta", "proposed"),
        ("gamma", "confirmed"),
    ]
    assert shown["beta"]["open_proposal"]["id"] == waiting["id"]
    assert shown["gamma"]["open_proposal"] is None
    assert (shown["gamma"]["version"], shown["alpha"]["version"]) == (1, 0)

    # New rules wait beside the policy that is still in force.
    newer = propose(owner, first, "gamma", rules="Be kind.")
    gamma = overview(owner, first)["gamma"]
    assert (gamma["state"], gamma["open_proposal"]["id"]) == ("confirmed", newer["id"])

    second_page = owner.get(path(first), params={"page": 2, "page_size": 2}).json()
    assert ([item["subreddit"] for item in second_page["items"]], second_page["total"]) == (
        ["gamma"],
        3,
    )
    assert list(overview(owner, first, search=" MA ")) == ["gamma"]
    assert overview(owner, first, search="%") == {}
    assert owner.get(path(first), params={"search": "\0"}).status_code == 422


def test_a_subreddit_says_what_replies_may_do_now(owner, first, propose):
    unknown = owner.get(path(first, "/unknown")).json()
    assert (unknown["state"], unknown["terms"]["mode"]) == ("none", "not_confirmed")
    assert (unknown["outcome"], unknown["ai_content"]) == (None, None)

    proposal = propose(owner, first)
    assert owner.get(path(first, "/saas")).json()["terms"]["mode"] == "not_confirmed"

    # Links stay unclear, which is not permission.
    confirm(owner, first, proposal)
    shown = owner.get(path(first, "/saas")).json()
    terms = shown["terms"]
    assert (terms["mode"], terms["may_mention_product"], terms["links_allowed"]) == (
        "draft",
        True,
        False,
    )
    assert (shown["outcome"], shown["ai_content"]) == ("mention_allowed", "allowed")
    reviewed, due = (
        datetime.fromisoformat(shown[name]) for name in ("last_reviewed_at", "recheck_due_at")
    )
    assert due - reviewed == timedelta(days=90)


def test_a_recheck_is_due_after_the_configured_period(
    app, owner, first, propose, session_for, monkeypatch
):
    confirm(owner, first, propose(owner, first))
    assert overview(owner, first)["saas"]["state"] == "confirmed"
    # Moving the clock is not possible in the database, so make the period pass at once.
    monkeypatch.setattr(
        "reach_copilot.policies.router.timedelta", lambda days: timedelta(microseconds=days)
    )
    assert overview(owner, first)["saas"]["state"] == "recheck_due"
    assert current_policy(session_for(first), "saas") is not None


def test_a_policy_does_not_depend_on_the_profile_list(owner, first, propose, session_for):
    address = f"/api/v1/organizations/{first.id}/subreddits"
    [item] = owner.post(address, json={"items": ["saas"]}).json()["added"]
    confirm(owner, first, propose(owner, first))
    before = overview(owner, first)["saas"]

    owner.delete(f"{address}/{item['id']}")
    assert overview(owner, first)["saas"] == before | {"listed": False}
    assert current_policy(session_for(first), "saas") is not None

    owner.post(address, json={"items": ["saas"]})
    assert overview(owner, first)["saas"] == before


# Who may do what


@pytest.mark.parametrize("role", Role)
def test_roles(client_for, owner, first, propose, role):
    proposal = propose(owner, first)
    client = client_for(first, role)
    views = 403 if role == Role.ANALYST else 200
    address = f"/saas/proposals/{proposal['id']}"
    for rest in ("", "/saas", "/saas/versions", address):
        assert client.get(path(first, rest)).status_code == views
    approves = role in {Role.OWNER, Role.ADMIN}
    assert confirm(client, first, proposal).status_code == (201 if approves else 403)
    if not approves:
        confirm(owner, first, proposal)
    assert client.get(path(first, "/saas/versions/1")).status_code == views
    proposes = role in {Role.OWNER, Role.RESEARCHER}
    pasted = client.post(path(first, "/saas/proposals"), json={"rules_text": RULES})
    assert pasted.status_code == (202 if proposes else 403)


def test_another_organization_cannot_reach_policies(
    client_for, owner, organizations, propose, session, session_for
):
    first, second = organizations
    proposal = propose(owner, first)
    confirm(owner, first, proposal)
    stranger = client_for(second, Role.OWNER)
    address = f"/saas/proposals/{proposal['id']}"

    for rest in ("", "/saas", "/saas/versions", "/saas/versions/1", address):
        assert stranger.get(path(first, rest)).status_code == 404
    assert confirm(stranger, first, proposal, version=1).status_code == 404
    pasted = stranger.post(path(first, "/saas/proposals"), json={"rules_text": RULES})
    assert pasted.status_code == 404

    # The same things, asked for through their own organization.
    assert overview(stranger, second) == {}
    assert stranger.get(path(second, "/saas")).json()["current"] is None
    assert stranger.get(path(second, "/saas/versions")).json()["total"] == 0
    assert stranger.get(path(second, "/saas/versions/1")).status_code == 404
    assert stranger.get(path(second, address)).status_code == 404
    assert confirm(stranger, second, proposal).status_code == 404
    assert current_policy(session_for(second), "saas") is None

    # Both can have version 1 of the same subreddit.
    assert confirm(stranger, second, propose(stranger, second)).json()["version"] == 1

    row = session.scalars(
        select(PolicyVersion).where(PolicyVersion.organization_id == first.id)
    ).one()
    session.add(
        PolicyVersion(
            organization_id=second.id,
            subreddit="other",
            version=1,
            proposal_id=row.proposal_id,
            policy=row.policy,
            rules_text=row.rules_text,
            notes={},
            last_reviewed_at=row.last_reviewed_at,
            confirmed_by_user_id=row.confirmed_by_user_id,
        )
    )
    with pytest.raises(IntegrityError):
        session.flush()
    session.rollback()


def test_a_job_cannot_read_another_organizations_proposal(
    app, engine, owner, organizations, propose, ai
):
    first, second = organizations
    client = ai()
    proposal = propose(owner, first, read=False)
    propose_policy.run(JobContext(engine, app.state.broker), str(second.id), proposal["id"])
    assert client.requests == []


def test_deleting_an_organization_removes_its_policies(owner, first, propose, session):
    confirm(owner, first, propose(owner, first))
    session.execute(text("DELETE FROM organizations WHERE id = :id"), {"id": first.id})
    session.commit()
    assert session.scalars(select(SavedProposal)).all() == []
    assert session.scalars(select(PolicyVersion)).all() == []
