"""The rails every agent runs on. Each agent's own behavior is tested in its own file."""

import ast
import importlib
import uuid
from dataclasses import replace
from pathlib import Path

import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import DBAPIError
from test_replies import add_fact as add_fact

from reach_copilot.agents import harness, library, new, registry
from reach_copilot.agents.contract import (
    AgentResult,
    Budget,
    Citation,
    CompanyContext,
    Draft,
    Drafts,
    Fact,
    Gate,
    Scope,
    Tool,
)
from reach_copilot.agents.drafts import work_on_task
from reach_copilot.agents.grounding import check_draft
from reach_copilot.agents.models import AgentDraft, AgentTask
from reach_copilot.agents.testing import check_contract, forbidden_in, try_agent
from reach_copilot.agents.toolbox import NotDeclared
from reach_copilot.audit.models import AuditLog
from reach_copilot.jobs.job import JobContext
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.runs import RunFailed
from reach_copilot.knowledge.models import KnowledgeChunk
from reach_copilot.models import OrganizationMember, Role
from reach_copilot.providers.fakes import FakeEmbeddings, FakeLLMClient
from reach_copilot.providers.llm import LLM, LLMError, Purpose
from reach_copilot.usage.models import UsageRecord

SOURCE = Path(harness.__file__).parents[1]
FACT = Fact(id=uuid.uuid4(), text="Zentro costs $15 per seat each month.")


@pytest.fixture(scope="module")
def made(tmp_path_factory):
    """A new agent, exactly as the starter writes it."""
    root = tmp_path_factory.mktemp("new_agent")
    (root / new.LIBRARY).mkdir(parents=True)
    (root / "tests").mkdir()
    _, tests = new.create("sample_note", root)
    library.__path__.append(str(root / new.LIBRARY))
    module = importlib.import_module("reach_copilot.agents.library.sample_note")
    module.tests = tests
    yield module
    library.__path__.pop()


@pytest.fixture
def agent(made, monkeypatch):
    monkeypatch.setitem(registry.AGENTS, made.AGENT.name, made.AGENT)
    return made.AGENT


def answer(made, words, *facts):
    sentence = made.WrittenSentence(text=words, facts=list(facts))
    return made.Answer(title="Prices", sentences=[sentence])


# The contract


@pytest.mark.parametrize("name", registry.AGENTS)
def test_every_agent_keeps_to_the_contract(name):
    assert registry.AGENTS[name].name == name
    check_contract(registry.AGENTS[name])


@pytest.mark.parametrize(
    "changes",
    [
        {"name": "No Spaces"},
        {"version": 0},
        {"about": " "},
        {"budget": Budget(ai_calls=0, seconds=60)},
        {"budget": Budget(ai_calls=11, seconds=60)},
        {"budget": Budget(ai_calls=1, seconds=3600)},
        {"budget": Budget(ai_calls=1, seconds=60, searches=1)},
        {"tools": frozenset({Tool.ASK_AI, Tool.SEARCH_KNOWLEDGE})},
        {"scopes": frozenset({Scope.PROFILE})},
        {"result": AgentResult},
    ],
)
def test_a_declaration_that_makes_no_sense_is_refused(made, changes):
    with pytest.raises(ValueError, match="Agent"):
        replace(made.AGENT, **changes)


def test_no_tool_acts_outside_the_app():
    """Think twice before changing this. People post and send, never an agent."""
    assert set(Tool) == {"ask_ai", "search_knowledge"}


@pytest.mark.parametrize(
    "line",
    [
        "import httpx2",
        "import os",
        "from sqlalchemy import select",
        "from reach_copilot.db import build_engine",
        "from reach_copilot.settings import Settings",
        "from reach_copilot.providers.build import build_llm",
        "from . import harness",
        "open('/etc/passwd')",
        "__import__('os')",
    ],
)
def test_the_kit_finds_ways_around_the_toolbox(line):
    assert forbidden_in(line)


def test_only_the_known_places_use_the_ai_without_the_harness():
    """New AI work belongs in an agent. These are older than the harness, and verification is
    part of the Reply Studio's gate. Take one off the list when it moves; add none."""
    direct = {
        str(file.relative_to(SOURCE))
        for file in SOURCE.rglob("*.py")
        if any(
            isinstance(node, ast.Name) and node.id in {"build_llm", "metered_llm"}
            for node in ast.walk(ast.parse(file.read_text()))
        )
    }
    # Not AI work: it tries a new key with one fixed question, before there is any customer.
    direct.remove("set_up.py")
    assert direct == {
        "agents/harness.py",
        "policies/jobs.py",
        "profile/suggestions.py",
        "replies/jobs.py",
        "scoring/jobs.py",
        "visibility/router.py",
        "visibility/runs.py",
    }


# The harness


def test_the_starter_makes_an_agent_that_passes_its_own_tests(made):
    tests = {"__name__": "generated"}
    exec(made.tests.read_text(), tests)
    names = [name for name in tests if name.startswith("test_")]
    assert len(names) == 4
    for name in names:
        tests[name]()


def test_the_starter_never_overwrites(made):
    root = made.tests.parents[1]
    with pytest.raises(ValueError, match="Already there"):
        new.create("sample_note", root)
    with pytest.raises(ValueError, match="small letters"):
        new.create("../evil", root)


def attempt(made, work, **changes):
    agent = replace(made.AGENT, work=work, **changes)
    answers = [answer(made, "Hello.")] * 5
    return try_agent(agent, made.Objective(topic="Prices"), answers=answers, facts=[FACT])


def ask(made, toolbox, purpose=Purpose.DRAFTING):
    return toolbox.llm.generate(
        purpose=purpose, instructions="", untrusted_content="", output_type=made.Answer
    )


def hello(*citations):
    return Drafts(drafts=[Draft(text="Hello.", citations=list(citations))])


def test_an_agent_cannot_ask_more_often_than_its_budget(made):
    def greedy(task, toolbox):
        for _ in range(2):
            ask(made, toolbox)

    with pytest.raises(RunFailed) as stopped:
        attempt(made, greedy)
    assert stopped.value.code == "budget_used"


def test_catching_the_refusal_does_not_help(made):
    def stubborn(task, toolbox):
        ask(made, toolbox)
        try:
            ask(made, toolbox)
        except RunFailed:
            return hello()

    with pytest.raises(RunFailed) as stopped:
        attempt(made, stubborn)
    assert stopped.value.code == "budget_used"


@pytest.mark.parametrize(
    "work",
    [
        lambda made, toolbox: toolbox.search_knowledge("prices"),
        lambda made, toolbox: ask(made, toolbox, Purpose.SCORING),
        lambda made, toolbox: "just a text",
    ],
    ids=["tool", "purpose", "result"],
)
def test_what_is_not_declared_is_refused(made, work):
    with pytest.raises(NotDeclared):
        attempt(made, lambda task, toolbox: work(made, toolbox))


def test_facts_need_their_scope(made):
    changes = {"scopes": frozenset({Scope.PROFILE}), "question": None}
    with pytest.raises(NotDeclared):
        attempt(made, lambda task, toolbox: hello(), **changes)


def test_a_source_that_was_never_given_is_refused(made):
    invented = Citation(sentence="Hello.", facts=[uuid.uuid4()])
    with pytest.raises(RunFailed) as stopped:
        attempt(made, lambda task, toolbox: hello(invented))
    assert stopped.value.code == "invented_source"


def test_what_an_agent_looks_up_may_be_cited(made):
    found = Fact(id=uuid.uuid4(), text="It is a help desk.")

    def search(task, toolbox):
        (fact,) = toolbox.search_knowledge("What is it?")
        return hello(Citation(sentence="Hello.", facts=[fact.id]))

    searching = replace(
        made.AGENT,
        work=search,
        tools=frozenset({Tool.SEARCH_KNOWLEDGE}),
        budget=Budget(ai_calls=0, seconds=60, searches=1),
    )
    trial = try_agent(searching, made.Objective(topic="Prices"), found=[found])
    assert trial.result.cited() == {found.id}


@pytest.mark.parametrize(
    ("words", "cited", "codes"),
    [
        ("Each seat costs $15 a month.", True, []),
        ("Each seat costs $9 a month.", True, ["number_without_source"]),
        ("Each seat costs $15 a month.", False, ["number_without_source"]),
        ("Acme Labs answers within minutes.", False, ["claim_about_us"]),
        ("Write down what your team needs.", False, ["no_source"]),
        # The person who asked said so.
        ("You have 6 people.", False, ["no_source"]),
        ("See https://example.com/a1b2c3 for more.", False, ["no_source"]),
    ],
)
def test_what_the_check_of_a_draft_finds(words, cited, codes):
    citations = [Citation(sentence=words, facts=[FACT.id])] if cited else []
    context = CompanyContext(company_name="Acme Labs")
    told = ["We are 6 people"]
    found = check_draft(Draft(text=words, citations=citations), {FACT.id: FACT}, context, told)
    assert [problem.code for problem in found] == codes
    assert all(problem.blocks == (problem.code == "number_without_source") for problem in found)


# From the request to the approved text


class Office:
    def __init__(self, client, organization, context):
        self.client = client
        self.path = f"/api/v1/organizations/{organization.id}/agents"
        self.organization = organization
        self.context = context

    def start(self, key="a-key-of-mine", topic="What does Zentro cost?", client=None):
        body = {"key": key, "objective": {"topic": topic}}
        return (client or self.client).post(f"{self.path}/sample_note/tasks", json=body)

    def work(self, task):
        work_on_task.run(self.context, str(self.organization.id), task["job_run_id"], task["id"])
        runs = f"/api/v1/organizations/{self.organization.id}/job-runs"
        return self.client.get(f"{runs}/{task['job_run_id']}").json()

    def drafts(self, status="pending"):
        return self.client.get(f"{self.path}/drafts", params={"status": status}).json()

    def decide(self, draft, step, client=None, **body):
        path = f"{self.path}/drafts/{draft['id']}/{step}"
        return (client or self.client).post(path, json=body or None)


@pytest.fixture
def ai(monkeypatch, made):
    client = FakeLLMClient([answer(made, "Each seat costs $15 a month.", 1)] * 5)
    monkeypatch.setattr(harness, "build_llm", lambda _: LLM(client, default_model="m"))
    monkeypatch.setattr(harness, "build_embeddings", lambda _: FakeEmbeddings())
    return client


@pytest.fixture
def office(app, engine, client_for, organizations, agent, ai, add_fact):
    add_fact(organizations[0], FACT.text)
    context = JobContext(engine, app.state.broker)
    return Office(client_for(organizations[0], Role.OWNER), organizations[0], context)


def test_a_draft_waits_for_approval_before_anyone_gets_it(office, session):
    task = office.start().json()
    assert office.work(task)["status"] == "succeeded"
    (draft,) = office.drafts()
    assert (draft["text"], draft["problems"]) == ("Each seat costs $15 a month.", [])
    assert [fact["text"] for fact in draft["facts"]] == [FACT.text]

    refused = office.decide(draft, "open")
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "not_approved")
    assert office.decide(draft, "approve").json()["status"] == "approved"
    assert office.decide(draft, "open").json()["text"] == draft["text"]
    assert office.decide(draft, "reject", comment="No").status_code == 409

    actions = set(session.scalars(select(AuditLog.action)))
    assert {"agent_task_started", "agent_draft_approved", "agent_draft_opened"} <= actions
    assert "drafting" in set(session.scalars(select(UsageRecord.purpose)))


def test_the_same_key_starts_the_work_once(office, session, ai):
    first, again = office.start().json(), office.start().json()
    assert first == again
    assert office.start(topic="Something else").status_code == 409
    for _ in range(2):  # The queue may deliver a job twice.
        office.work(first)
    assert (len(ai.requests), len(office.drafts())) == (1, 1)
    assert len(session.scalars(select(AgentTask)).all()) == 1


def test_a_draft_with_an_invented_number_cannot_be_approved(office, ai, made):
    ai._replies = iter([answer(made, "Each seat costs $9 a month.", 1)])
    office.work(office.start().json())
    (draft,) = office.drafts()
    refused = office.decide(draft, "approve")
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "draft_blocked")
    assert office.decide(draft, "reject", comment="Wrong price").json()["comment"] == "Wrong price"


def test_a_draft_whose_source_is_gone_can_neither_be_approved_nor_used(office, session):
    for key in ("the-first-key", "the-second-key"):
        office.work(office.start(key).json())
    waiting, approved = office.drafts()
    assert office.decide(approved, "approve").status_code == 200
    session.execute(update(KnowledgeChunk).values(text="Zentro costs $20."))
    session.commit()
    for draft, step in ((waiting, "approve"), (approved, "open")):
        assert office.decide(draft, step).json()["error"]["code"] == "sources_changed"


def test_roles_decide_who_starts_and_who_approves(office, client_for, organizations):
    analyst = client_for(organizations[0], Role.ANALYST)
    assert office.start(client=analyst).status_code == 403
    office.work(office.start().json())
    (draft,) = office.drafts()
    researcher = client_for(organizations[0], Role.RESEARCHER)
    assert office.decide(draft, "approve", researcher).status_code == 403


def test_work_stops_when_its_person_lost_the_role_meanwhile(office, session, ai):
    task = office.start().json()
    session.execute(update(OrganizationMember).values(roles=["analyst"]))
    session.commit()
    office.work(task)
    assert session.scalar(select(JobRun.error_code)) == "not_allowed"
    assert ai.requests == []


def test_no_other_organization_sees_or_decides_anything(office, client_for, organizations):
    office.work(office.start().json())
    (draft,) = office.drafts()
    stranger = client_for(organizations[1], Role.OWNER)
    assert office.decide(draft, "approve", stranger).status_code == 404
    theirs = f"/api/v1/organizations/{organizations[1].id}/agents/drafts"
    assert stranger.get(theirs).json() == []
    assert stranger.post(f"{theirs}/{draft['id']}/approve").status_code == 404


def test_the_plan_limits_every_agent(office, limits):
    limits(drafts=0)
    assert office.start().status_code == 402


def test_an_ai_that_is_down_ends_the_run(office, ai):
    ai._replies = iter([LLMError("down", model="m")])
    run = office.work(office.start().json())
    assert (run["status"], run["error"]["code"]) == ("failed", "ai_unavailable")
    assert office.drafts() == []


def test_an_agent_outside_the_shared_gate_cannot_be_started_here(office):
    body = {"key": "a-key-of-mine", "objective": {}}
    assert office.client.post(f"{office.path}/reply_writer/tasks", json=body).status_code == 404
    names = [agent["name"] for agent in office.client.get(office.path).json()]
    assert names == ["sample_note"]
    assert registry.AGENTS["reply_writer"].gate is Gate.REPLIES


def test_wrong_input_is_named_without_repeating_it(office):
    refused = office.start(topic="x")
    assert refused.status_code == 422
    assert "topic" in refused.json()["error"]["message"]


def test_the_database_keeps_a_draft_as_it_was_approved(office, session):
    office.work(office.start().json())
    office.decide(office.drafts()[0], "approve")
    for change in ({"text": "Other"}, {"status": "pending"}):
        with pytest.raises(DBAPIError, match="cannot be changed"):
            session.execute(update(AgentDraft).values(**change))
        session.rollback()


def test_an_agent_that_is_not_registered_does_not_run(made):
    with pytest.raises(NotDeclared, match="registry"):
        harness.perform(None, None, made.AGENT, objective=None, context=None)
