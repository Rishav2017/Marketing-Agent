"""The list of threads somebody works on a reply for."""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import Query
from pydantic import AfterValidator, BaseModel
from sqlalchemy import ColumnElement, and_, case, func, or_, select

from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.router import EmptyIsNone
from reach_copilot.profile.text import one_line
from reach_copilot.replies.approval_models import CURRENT, ReplyApproval
from reach_copilot.replies.models import (
    ReplyDraft,
    ReplyProject,
    ReplyRevision,
    ReplyVerification,
    ThreadResearch,
)
from reach_copilot.replies.verification import Outcome
from reach_copilot.replies.workflow import STATE_OF_REQUEST, State
from reach_copilot.scoring.models import ThreadScore
from reach_copilot.threads.models import Thread, ThreadContent, ThreadStatus

router = organization_router("/replies", tags=["replies"])


class ReplySummary(BaseModel):
    thread_id: uuid.UUID
    title: str | None
    url: str
    community: str | None
    # As the workflow counts it, with one difference: "verified" is the last check of a draft's
    # newest version. The Studio says whether that check still counts, because the policy or the
    # knowledge may have changed since.
    state: State
    # Drafts that still have their text.
    drafts: int
    # The last change of the thread's text, the choices, the research, a draft or its approval.
    last_worked_on_at: datetime


class ReplyPage(BaseModel):
    items: list[ReplySummary]
    total: int
    page: int
    page_size: int


@router.get("")
def list_replies(
    access: Annotated[Access, allow(Permission.VIEW_WORK)],
    state: State | None = None,
    search: Annotated[
        Annotated[str, AfterValidator(one_line(200))] | None, EmptyIsNone, Query()
    ] = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> ReplyPage:
    """Threads with pasted text or reply work, last worked on first. Dismissed ones are left out."""
    newest = (
        select(
            ReplyDraft.project_id,
            ReplyRevision.id,
            ReplyRevision.created_at,
            ReplyRevision.text.is_not(None).label("has_text"),
        )
        .join(ReplyRevision, ReplyRevision.draft_id == ReplyDraft.id)
        .distinct(ReplyRevision.draft_id)
        .order_by(ReplyRevision.draft_id, ReplyRevision.number.desc())
        .subquery()
    )
    last_check = (
        select(ReplyVerification.revision_id, ReplyVerification.outcome)
        .distinct(ReplyVerification.revision_id)
        .order_by(ReplyVerification.revision_id, ReplyVerification.created_at.desc())
        .subquery()
    )
    may_be_approved = last_check.c.outcome.in_([Outcome.PASS, Outcome.NEEDS_REVISION])
    work = (
        select(
            newest.c.project_id,
            func.count().filter(newest.c.has_text).label("drafts"),
            func.max(newest.c.created_at).label("changed_at"),
            func.bool_or(and_(newest.c.has_text, may_be_approved)).label("verified"),
        )
        .outerjoin(last_check, last_check.c.revision_id == newest.c.id)
        .group_by(newest.c.project_id)
        .subquery()
    )
    drafts = func.coalesce(work.c.drafts, 0)
    state_now: ColumnElement[Any] = case(
        *(
            (ReplyApproval.status == status.value, state.value)
            for status, state in STATE_OF_REQUEST.items()
        ),
        (work.c.verified.is_(True), State.VERIFIED.value),
        (drafts > 0, State.DRAFTED.value),
        (or_(ThreadResearch.id.is_not(None), ThreadScore.id.is_not(None)), State.ANALYZED.value),
        else_=State.DISCOVERED.value,
    )
    # GREATEST leaves out what is null.
    worked_on = func.greatest(
        ThreadContent.added_at,
        ReplyProject.updated_at,
        ThreadResearch.updated_at,
        work.c.changed_at,
        ReplyApproval.updated_at,
    )
    query = (
        select(
            Thread.id.label("thread_id"),
            Thread.title,
            Thread.url,
            Thread.community,
            state_now.label("state"),
            drafts.label("drafts"),
            worked_on.label("last_worked_on_at"),
        )
        .outerjoin(ReplyProject, ReplyProject.thread_id == Thread.id)
        .outerjoin(ThreadResearch, ThreadResearch.project_id == ReplyProject.id)
        .outerjoin(work, work.c.project_id == ReplyProject.id)
        # A project has at most one current request.
        .outerjoin(
            ReplyApproval,
            and_(ReplyApproval.project_id == ReplyProject.id, ReplyApproval.status.in_(CURRENT)),
        )
        .outerjoin(ThreadScore, ThreadScore.thread_id == Thread.id)
        .outerjoin(
            ThreadContent,
            and_(ThreadContent.thread_id == Thread.id, ThreadContent.delete_at > datetime.now(UTC)),
        )
        .where(
            Thread.status != ThreadStatus.DISMISSED,
            or_(ReplyProject.id.is_not(None), ThreadContent.id.is_not(None)),
        )
    )
    if state is not None:
        query = query.where(state_now == state.value)
    if search is not None:
        query = query.where(func.strpos(Thread.search_text, func.lower(search)) > 0)
    rows = access.session.execute(
        query.order_by(worked_on.desc(), Thread.id).limit(page_size).offset((page - 1) * page_size)
    ).all()
    total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
    return ReplyPage(
        items=[ReplySummary.model_validate(row, from_attributes=True) for row in rows],
        total=total,
        page=page,
        page_size=page_size,
    )
