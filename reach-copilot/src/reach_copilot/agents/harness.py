"""The only way an agent runs.

    result = perform(session, run, agent, objective=..., context=..., facts=...).value

For every agent it checks, in this order: that it is registered, that the person who started it
is still a member and still allowed to, and that it gets only what its scopes name. It meters the
AI, enforces the budget, holds no database connection while the agent works, and refuses a result
of the wrong type or with sources it never gave.

The session belongs to one organization, and row-level security keeps it there. The agent itself
never sees it. What happens to the result next is decided by the agent's gate.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

import structlog
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.agents.contract import Agent, AgentResult, Config, Fact, Scope, Task
from reach_copilot.agents.registry import AGENTS
from reach_copilot.agents.toolbox import NotDeclared, Toolbox
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.runs import Run, RunFailed
from reach_copilot.knowledge.search import Passage, embed_question, search_passages
from reach_copilot.models import OrganizationMember, Role
from reach_copilot.notifications.outages import tell_if_down
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.providers.build import build_embeddings, build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.services import Service
from reach_copilot.settings import Settings
from reach_copilot.tenancy import organization_session
from reach_copilot.usage.metered import metered_embeddings, metered_llm

log = structlog.get_logger(__name__)

PASSAGES = 8


@dataclass(frozen=True)
class Performed[R: AgentResult]:
    value: R
    # Every fact the agent saw: those it was given and those it looked up.
    given: dict[uuid.UUID, Fact]


def perform[O: BaseModel, C: BaseModel, Cfg: Config, R: AgentResult](
    session: Session,
    run: Run,
    agent: Agent[O, C, Cfg, R],
    *,
    objective: O,
    context: C,
    facts: Sequence[Fact] = (),
    config: Cfg | None = None,
) -> Performed[R]:
    """Commits the session first. Raises RunFailed with a reason for the customer."""
    if AGENTS.get(agent.name) is not agent:
        raise NotDeclared(f"Add {agent.name} to registry.py")
    require_starter(session, run, agent.permission)
    llm = metered_llm(session, build_llm(Settings()))

    def search(question: str) -> list[Fact]:
        with organization_session(run.engine, run.organization_id) as own:
            return as_facts(find_knowledge(own, question))

    toolbox = Toolbox(agent, llm=llm, search=search, given=facts)
    task = Task(objective, context, config or agent.config(), tuple(facts))
    session.commit()  # Hold no database connection while waiting for the AI.
    try:
        return Performed(work(agent, task, toolbox), toolbox.given)
    except ProviderError as error:
        raise service_failed(session, error, toolbox.last_service) from None


def work[O: BaseModel, C: BaseModel, Cfg: Config, R: AgentResult](
    agent: Agent[O, C, Cfg, R], task: Task[O, C, Cfg], toolbox: Toolbox
) -> R:
    """Everything that needs no database. The test kit runs agents through this too."""
    for value, declared in (
        (task.objective, agent.objective),
        (task.context, agent.context),
        (task.config, agent.config),
    ):
        if type(value) is not declared:
            raise NotDeclared(f"{agent.name} needs a {declared.__name__}")
    if task.facts and Scope.KNOWLEDGE not in agent.scopes:
        raise NotDeclared(f"{agent.name} does not declare {Scope.KNOWLEDGE}")
    result = agent.work(task, toolbox)
    toolbox.require_within_budget()
    if type(result) is not agent.result:
        raise NotDeclared(f"{agent.name} must return a {agent.result.__name__}")
    if invented := result.cited() - toolbox.given.keys():
        log.warning("agent_invented_source", agent=agent.name, count=len(invented))
        raise RunFailed(
            "invented_source", "The AI named a source that does not exist. Please try again."
        )
    return result


def require_starter(session: Session, run: Run, permission: Permission) -> None:
    """Roles may have changed while the job waited. Nobody's work goes on without its person."""
    user_id = session.get_one(JobRun, run.id).started_by
    member = session.scalar(select(OrganizationMember).where(OrganizationMember.user_id == user_id))
    if member is None or permission not in permissions_for([Role(role) for role in member.roles]):
        raise RunFailed("not_allowed", "The person who started this may no longer do so.")


def find_knowledge(session: Session, question: str, limit: int = PASSAGES) -> list[Passage]:
    """Commits before it waits for the outside service."""
    embeddings = metered_embeddings(session, build_embeddings(Settings()))
    session.commit()
    embedded = embed_question(embeddings, question)
    return search_passages(session, embedded, limit=limit) if embedded else []


def as_facts(passages: Sequence[Passage]) -> list[Fact]:
    return [Fact(id=passage.chunk_id, text=passage.text) for passage in passages]


def service_failed(
    session: Session, error: ProviderError, service: Service = Service.AI
) -> RunFailed:
    """Commits: raising the result undoes only what the job does after this."""
    log.warning("agent_service_failed", provider=error.provider, reason=error.reason)
    tell_if_down(session, service, error)
    session.commit()
    return RunFailed("ai_unavailable", "The AI did not give a usable answer. Please try again.")
