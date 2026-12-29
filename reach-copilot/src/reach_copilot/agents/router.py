"""Starting agents and deciding on what they wrote. The same for every agent."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Self

from fastapi import Query, Request
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select

from reach_copilot.agents import drafts
from reach_copilot.agents.contract import Citation, Fact
from reach_copilot.agents.grounding import DraftProblem
from reach_copilot.agents.models import AgentDraft, AgentTask, DraftStatus
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission

router = organization_router("/agents", tags=["agents"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanStart = Annotated[Access, allow(Permission.EDIT_DRAFTS)]
CanApprove = Annotated[Access, allow(Permission.APPROVE_DRAFTS)]
CanUse = Annotated[Access, allow(Permission.EDIT_DRAFTS, Permission.PUBLISH_REPLIES)]

Comment = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2_000)]


class AgentView(BaseModel):
    name: str
    about: str
    version: int
    # JSON schemas of what to send as objective and config.
    objective: dict[str, Any]
    config: dict[str, Any]


class NewTask(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Made up by the sender. Sending the same one again never does the work twice.
    key: Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=200)]
    objective: dict[str, Any]
    config: dict[str, Any] = {}


class TaskView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    agent: str
    # Follow it like any other job run.
    job_run_id: uuid.UUID | None


class DraftView(BaseModel):
    id: uuid.UUID
    task_id: uuid.UUID
    agent: str
    title: str
    text: str
    citations: list[Citation]
    facts: list[Fact]
    problems: list[DraftProblem]
    status: DraftStatus
    comment: str | None
    decided_at: datetime | None
    created_at: datetime

    @classmethod
    def of(cls, draft: AgentDraft) -> Self:
        return cls.model_validate(draft, from_attributes=True)


class Rejection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    comment: Comment


@router.get("")
def list_agents(access: CanView) -> list[AgentView]:
    return [
        AgentView(
            name=agent.name,
            about=agent.about,
            version=agent.version,
            objective=agent.objective.model_json_schema(),
            config=agent.config.model_json_schema(),
        )
        for agent in drafts.shared_agents()
    ]


@router.get("/drafts")
def list_drafts(
    access: CanView,
    status: DraftStatus = DraftStatus.PENDING,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[DraftView]:
    """The newest first."""
    rows = access.session.scalars(
        select(AgentDraft)
        .where(AgentDraft.status == status)
        .order_by(AgentDraft.created_at.desc(), AgentDraft.id.desc())
        .limit(limit)
    )
    return [DraftView.of(row) for row in rows]


@router.post(
    "/{name}/tasks",
    status_code=202,
    dependencies=[paid_limit("agent_tasks", 60, Permission.EDIT_DRAFTS)],
)
def start_task(name: str, body: NewTask, access: CanStart, request: Request) -> TaskView:
    task: AgentTask = drafts.start(
        access,
        request.app.state.broker,
        drafts.find_agent(name),
        key=body.key,
        objective=body.objective,
        config=body.config,
    )
    return TaskView.model_validate(task)


@router.post("/drafts/{draft_id}/approve")
def approve(draft_id: uuid.UUID, access: CanApprove) -> DraftView:
    view = DraftView.of(drafts.approve(access, draft_id))
    access.session.commit()
    return view


@router.post("/drafts/{draft_id}/reject")
def reject(draft_id: uuid.UUID, body: Rejection, access: CanApprove) -> DraftView:
    view = DraftView.of(drafts.reject(access, draft_id, body.comment))
    access.session.commit()
    return view


@router.post("/drafts/{draft_id}/open")
def open_draft(draft_id: uuid.UUID, access: CanUse) -> DraftView:
    """An approved text, for a person to use."""
    view = DraftView.of(drafts.open_draft(access, draft_id))
    access.session.commit()
    return view
