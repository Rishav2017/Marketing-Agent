"""The shared approval gate: starting a task, saving its drafts, and deciding on them.

`open_draft` is the only way to get a text out for use, and it gives only an approved one. Who
may approve is the same for every agent, so no agent can loosen it.
"""

import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from dramatiq import Broker
from pydantic import BaseModel, ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from reach_copilot.agents.contract import (
    Agent,
    CompanyContext,
    Drafts,
    Fact,
    Gate,
    Scope,
    Tool,
)
from reach_copilot.agents.grounding import DraftProblem, check_draft
from reach_copilot.agents.harness import as_facts, find_knowledge, perform, service_failed
from reach_copilot.agents.models import AgentDraft, AgentTask, DraftStatus
from reach_copilot.agents.registry import AGENTS
from reach_copilot.audit.actions import Action, AgentDraftStep, AgentTaskStarted, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import tracked_job
from reach_copilot.jobs.runs import Run, RunFailed
from reach_copilot.knowledge.models import KnowledgeChunk, KnowledgeVersion
from reach_copilot.knowledge.models import Status as IndexStatus
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission
from reach_copilot.posters.service import employer_name
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.profile.service import get_product
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.services import Service
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.metered import meter_of
from reach_copilot.usage.models import Operation

type AnyAgent = Agent[Any, Any, Any, Any]


def shared_agents() -> list[AnyAgent]:
    """Those that anyone with the permission can start. The others belong to their own pages."""
    return [agent for agent in AGENTS.values() if agent.gate is Gate.DRAFTS]


def find_agent(name: str) -> AnyAgent:
    agent = AGENTS.get(name)
    if agent is None or agent.gate is not Gate.DRAFTS:
        raise ApiError(404, "not_found", "This agent does not exist.")
    return agent


# Starting


def start(
    access: Access,
    broker: Broker,
    agent: AnyAgent,
    *,
    key: str,
    objective: Mapping[str, Any],
    config: Mapping[str, Any],
) -> AgentTask:
    """The task for this key, new or not. Commits."""
    if agent.permission not in access.permissions:
        raise ApiError(403, "not_allowed", "Your role does not allow this")
    values = {
        "objective": checked(agent.objective, objective),
        "config": checked(agent.config, config),
    }
    if existing := find_task(access.session, agent, key):
        return same_task(existing, values)
    meter = meter_of(Operation.AI, agent.purpose)
    if meter and Tool.ASK_AI in agent.tools:
        check_limit(access.session, meter, agent.budget.ai_calls)
    task = AgentTask(
        id=uuid.uuid4(), agent=agent.name, key=key, started_by_user_id=access.user.id, **values
    )
    try:
        with access.session.begin_nested():
            access.session.add(task)
            access.session.flush()
    except IntegrityError:  # The same request came twice at the same moment.
        existing = find_task(access.session, agent, key)
        if existing is None:
            raise
        return same_task(existing, values)
    target = Target(TargetType.AGENT_TASK, task.id)
    record(access, Action.AGENT_TASK_STARTED, target, AgentTaskStarted(agent=agent.name))
    task_id = task.id
    run = work_on_task.start(broker, access.session, access.user.id, str(task_id))
    task.job_run_id = run.id
    access.session.commit()
    return task


def checked(model: type[BaseModel], values: Mapping[str, Any]) -> dict[str, Any]:
    try:
        return model.model_validate(values).model_dump(mode="json")
    except ValidationError as error:
        fields = ", ".join(".".join(map(str, one["loc"])) or "input" for one in error.errors())
        raise ApiError(422, "invalid_input", f"Check these fields: {fields}.") from None


def find_task(session: Session, agent: AnyAgent, key: str) -> AgentTask | None:
    return session.scalar(
        select(AgentTask).where(AgentTask.agent == agent.name, AgentTask.key == key)
    )


def same_task(task: AgentTask, values: Mapping[str, Any]) -> AgentTask:
    if {"objective": task.objective, "config": task.config} != values:
        raise ApiError(409, "key_already_used", "This key was used for different work.")
    return task


# Working


@tracked_job(max_retries=1, time_limit_seconds=10 * 60)
def work_on_task(session: Session, run: Run, task_id: str) -> None:
    task = session.get(AgentTask, uuid.UUID(task_id))
    agent = AGENTS.get(task.agent) if task else None
    if task is None or agent is None:
        raise RunFailed("not_found", "This work or its agent no longer exists.")
    run.result_id = task.id
    if session.scalar(select(AgentDraft.id).where(AgentDraft.task_id == task.id).limit(1)):
        return  # An attempt before this one finished it.
    objective = agent.objective.model_validate(task.objective)
    config = agent.config.model_validate(task.config)
    told = texts_in(task.objective)
    # For the checks. The agent gets it only if it declares the scope.
    company = read_company(session)
    context = company if Scope.PROFILE in agent.scopes else CompanyContext()
    session.commit()

    facts: list[Fact] = []
    if agent.question is not None:
        run.report("reading_knowledge")
        try:
            facts = as_facts(find_knowledge(session, agent.question(objective)))
        except ProviderError as error:
            raise service_failed(session, error, Service.EMBEDDINGS) from None
    run.report("working")
    result = perform(
        session,
        run,
        agent,
        objective=objective,
        context=agent.context.model_validate(context.model_dump()),
        facts=facts,
        config=config,
    )
    save(session, uuid.UUID(task_id), agent, result.value, result.given, company, told)


def read_company(session: Session) -> CompanyContext:
    product = get_product(session)
    return CompanyContext(
        company_name=employer_name(session),
        product=ProductFacts.model_validate(product.facts) if product else None,
    )


def texts_in(value: Any) -> list[str]:
    if isinstance(value, dict):
        return [text for one in value.values() for text in texts_in(one)]
    if isinstance(value, list):
        return [text for one in value for text in texts_in(one)]
    return [] if value is None or isinstance(value, bool) else [str(value)]


def save(
    session: Session,
    task_id: uuid.UUID,
    agent: AnyAgent,
    result: Drafts,
    given: Mapping[uuid.UUID, Fact],
    company: CompanyContext,
    told: Sequence[str],
) -> None:
    for position, draft in enumerate(result.drafts):
        cited = {fact for citation in draft.citations for fact in citation.facts}
        problems = check_draft(draft, given, company, told)
        session.add(
            AgentDraft(
                task_id=task_id,
                position=position,
                agent=agent.name,
                agent_version=agent.version,
                title=draft.title,
                text=draft.text,
                citations=[one.model_dump(mode="json") for one in draft.citations],
                facts=[given[fact].model_dump(mode="json") for fact in sorted(cited)],
                problems=[one.model_dump(mode="json") for one in problems],
            )
        )
    session.flush()


# Deciding


def approve(access: Access, draft_id: uuid.UUID) -> AgentDraft:
    draft = lock_pending(access, draft_id)
    if any(DraftProblem.model_validate(problem).blocks for problem in draft.problems):
        raise ApiError(409, "draft_blocked", "A number in this draft has no source. Reject it.")
    require_current_sources(access.session, draft)
    return decide(access, draft, DraftStatus.APPROVED, Action.AGENT_DRAFT_APPROVED)


def reject(access: Access, draft_id: uuid.UUID, comment: str) -> AgentDraft:
    draft = lock_pending(access, draft_id)
    draft.comment = comment
    return decide(access, draft, DraftStatus.REJECTED, Action.AGENT_DRAFT_REJECTED)


def open_draft(access: Access, draft_id: uuid.UUID) -> AgentDraft:
    """For using the text outside the app, which a person does."""
    draft = find_draft(access.session, draft_id)
    if draft.status != DraftStatus.APPROVED:
        raise ApiError(409, "not_approved", "This draft is not approved.")
    require_current_sources(access.session, draft)
    audit(access, draft, Action.AGENT_DRAFT_OPENED)
    return draft


def find_draft(session: Session, draft_id: uuid.UUID, *, lock: bool = False) -> AgentDraft:
    query = select(AgentDraft).where(AgentDraft.id == draft_id)
    draft = session.scalar(query.with_for_update() if lock else query)
    if draft is None:
        raise ApiError(404, "not_found", "This draft was not found.")
    return draft


def lock_pending(access: Access, draft_id: uuid.UUID) -> AgentDraft:
    if Permission.APPROVE_DRAFTS not in access.permissions:
        raise ApiError(403, "not_allowed", "Your role does not allow this")
    draft = find_draft(access.session, draft_id, lock=True)
    if draft.status != DraftStatus.PENDING:
        raise ApiError(409, "already_decided", "Someone already decided on this draft.")
    return draft


def decide(access: Access, draft: AgentDraft, status: DraftStatus, action: Action) -> AgentDraft:
    draft.status = status
    draft.decided_at = datetime.now(UTC)
    draft.decided_by_user_id = access.user.id
    access.session.flush()
    audit(access, draft, action)
    return draft


def audit(access: Access, draft: AgentDraft, action: Action) -> None:
    target = Target(TargetType.AGENT_DRAFT, draft.id)
    record(access, action, target, AgentDraftStep(agent=draft.agent))


def require_current_sources(session: Session, draft: AgentDraft) -> None:
    """Indexing again gives passages new IDs, so their texts are compared."""
    texts = {Fact.model_validate(fact).text for fact in draft.facts}
    still_there = set(
        session.scalars(
            select(KnowledgeChunk.text)
            .join(KnowledgeVersion, KnowledgeVersion.id == KnowledgeChunk.version_id)
            .where(KnowledgeVersion.status == IndexStatus.READY, KnowledgeChunk.text.in_(texts))
        )
    )
    if texts - still_there:
        raise ApiError(
            409, "sources_changed", "Your knowledge base no longer says this. Start again."
        )
