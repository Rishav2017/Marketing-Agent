"""Endpoints for submitting, approving and sending back replies, and for the daily limit.

Every step answers with the new `WorkflowView`. A refused step gets 409 with a `BlockerCode`, or
`wrong_state`, `already_submitted`, `already_published` or `draft_changed`.
While a reply is being posted, changing it gets 409 `being_posted`.
"""

import uuid
from collections.abc import Iterable
from datetime import datetime
from typing import Annotated

from fastapi import Query
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.models import User
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.text import paragraphs
from reach_copilot.replies.approval_models import EndReason, ReplyApproval, RequestStatus
from reach_copilot.replies.approvals import current_request
from reach_copilot.replies.models import DraftKind, ReplyProject, ReplyRevision
from reach_copilot.replies.service import drafts_of, find_project, newest_revision, read_desk
from reach_copilot.replies.verification import Outcome
from reach_copilot.replies.workflow import (
    DEFAULT_DAILY_LIMIT,
    STATE_OF_REQUEST,
    Blocker,
    BlockerCode,
    State,
    approve,
    approving_blockers,
    change_limit,
    daily_limit,
    opening_blockers,
    readiness,
    saved_limit,
    send_back,
    state_of,
    submit,
)
from reach_copilot.threads.models import Thread
from reach_copilot.threads.service import find_thread

workflow_router = organization_router("/threads/{thread_id}/reply", tags=["reply workflow"])
requests_router = organization_router("/reply-requests", tags=["reply workflow"])
limit_router = organization_router("/reply-limit", tags=["reply workflow"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanSubmit = Annotated[Access, allow(Permission.EDIT_DRAFTS)]
CanApprove = Annotated[Access, allow(Permission.APPROVE_DRAFTS)]
CanChangeLimit = Annotated[Access, allow(Permission.MANAGE_LIMITS)]

MAX_COMMENT = 2_000
Page = Annotated[int, Query(ge=1, le=10_000)]
PageSize = Annotated[int, Query(ge=1, le=100)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NewRequest(_Body):
    draft_id: uuid.UUID
    # The number of the version the person is looking at.
    based_on: Annotated[int, Field(strict=True, ge=1)]


class SentBack(_Body):
    comment: Annotated[str, AfterValidator(paragraphs(MAX_COMMENT))]


class LimitBody(_Body):
    daily_product_replies: Annotated[int, Field(strict=True, ge=0, le=20)]
    # The limit the person saw. If it is not the saved one anymore, nothing changes: 409
    # `limit_changed`. Leave it out to save in any case.
    based_on: Annotated[int, Field(strict=True)] | None = None


class BlockerView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    code: BlockerCode
    message: str


class ApprovedPoster(BaseModel):
    """As it was when the reply was approved."""

    id: uuid.UUID
    name: str
    reddit_username: str
    disclosure: str


class RequestView(BaseModel):
    id: uuid.UUID
    draft_id: uuid.UUID
    revision_id: uuid.UUID
    revision_number: int
    status: RequestStatus
    submitted_at: datetime
    # Emails are null after the account was deleted.
    submitted_by_email: str | None
    approved_at: datetime | None
    approved_by_email: str | None
    # The approved copy. Null until it is approved, and once the thread's text, which it repeated,
    # was deleted before it was published.
    text: str | None
    outcome: Outcome | None
    poster: ApprovedPoster | None
    mentions_product: bool | None
    opened_at: datetime | None
    published_at: datetime | None
    # Only for sent_back.
    comment: str | None
    # Only for ended.
    end_reason: EndReason | None
    closed_at: datetime | None
    closed_by_email: str | None


class CurrentRequestView(RequestView):
    # What stops approving a pending reply, or posting an approved one. Empty: nothing does.
    blocked_by: list[BlockerView]


class DraftState(BaseModel):
    draft_id: uuid.UUID
    kind: DraftKind
    revision_id: uuid.UUID
    revision_number: int
    state: State
    # What stops submitting it. Also empty while the thread has a current request.
    blocked_by: list[BlockerView]


class DailyLimitView(BaseModel):
    """For the person chosen to post. Days are UTC. Only replies naming the product count."""

    poster_id: uuid.UUID
    limit: int
    published_today: int
    # Approved, but not published yet. They hold their place.
    waiting: int
    remaining: int


class WorkflowView(BaseModel):
    thread_id: uuid.UUID
    state: State
    drafts: list[DraftState]
    # The thread's pending, approved or published reply. While there is one, nothing else can be
    # submitted.
    current: CurrentRequestView | None
    # The newest request that was sent back or ended, to show its comment or reason.
    last_closed: RequestView | None
    # Null while nobody is chosen to post, or they cannot.
    daily_limit: DailyLimitView | None


class RequestPage(BaseModel):
    items: list[RequestView]
    total: int
    page: int
    page_size: int


class RequestSummary(BaseModel):
    id: uuid.UUID
    thread_id: uuid.UUID
    thread_title: str | None
    community: str | None
    draft_id: uuid.UUID
    status: RequestStatus
    submitted_at: datetime
    submitted_by_email: str | None
    approved_at: datetime | None
    poster_id: uuid.UUID | None
    poster_name: str | None
    published_at: datetime | None


class RequestSummaryPage(BaseModel):
    items: list[RequestSummary]
    total: int
    page: int
    page_size: int


class LimitView(BaseModel):
    daily_product_replies: int
    # What counts until somebody chooses.
    default: int = DEFAULT_DAILY_LIMIT


@workflow_router.get("/workflow")
def read_workflow(thread_id: uuid.UUID, access: CanView) -> WorkflowView:
    find_thread(access.session, thread_id)
    return workflow_view(access.session, thread_id)


@workflow_router.post("/requests", status_code=201)
def submit_reply(thread_id: uuid.UUID, body: NewRequest, access: CanSubmit) -> WorkflowView:
    """Submit a verified draft for approval."""
    submit(access, thread_id, body.draft_id, body.based_on)
    return commit_and_view(access, thread_id)


@workflow_router.post("/requests/{request_id}/approve")
def approve_reply(thread_id: uuid.UUID, request_id: uuid.UUID, access: CanApprove) -> WorkflowView:
    """Approve exactly the version that was submitted, for the person chosen to post."""
    approve(access, thread_id, request_id)
    return commit_and_view(access, thread_id)


@workflow_router.post("/requests/{request_id}/send-back")
def send_reply_back(
    thread_id: uuid.UUID, request_id: uuid.UUID, body: SentBack, access: CanApprove
) -> WorkflowView:
    """Refuse a pending reply, or take back an approval that is not published yet."""
    send_back(access, thread_id, request_id, body.comment)
    return commit_and_view(access, thread_id)


@workflow_router.get("/requests")
def list_thread_requests(
    thread_id: uuid.UUID, access: CanView, page: Page = 1, page_size: PageSize = 20
) -> RequestPage:
    """Every request for this thread, newest first."""
    session = access.session
    find_thread(session, thread_id)
    project = find_project(session, thread_id)
    of_thread = ReplyApproval.project_id == (project.id if project else None)
    rows = session.scalars(
        select(ReplyApproval)
        .where(of_thread)
        .order_by(ReplyApproval.created_at.desc(), ReplyApproval.id)
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    return RequestPage(
        items=request_views(session, rows),
        total=session.scalar(select(func.count(ReplyApproval.id)).where(of_thread)) or 0,
        page=page,
        page_size=page_size,
    )


@requests_router.get("")
def list_requests(
    access: CanView,
    status: Annotated[list[RequestStatus] | None, Query(description="Leave out for all")] = None,
    page: Page = 1,
    page_size: PageSize = 20,
) -> RequestSummaryPage:
    """The organization's requests, newest first. `status=pending` is the approval queue."""
    session = access.session
    wanted = ReplyApproval.status.in_(status or list(RequestStatus))
    rows = session.execute(
        select(ReplyApproval, Thread)
        .join(ReplyProject, ReplyProject.id == ReplyApproval.project_id)
        .join(Thread, Thread.id == ReplyProject.thread_id)
        .where(wanted)
        .order_by(ReplyApproval.created_at.desc(), ReplyApproval.id)
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    emails = emails_of(session, (row.submitted_by_user_id for row, _ in rows))
    return RequestSummaryPage(
        items=[
            RequestSummary(
                id=row.id,
                thread_id=thread.id,
                thread_title=thread.title,
                community=thread.community,
                draft_id=row.draft_id,
                status=row.status,
                submitted_at=row.created_at,
                submitted_by_email=emails.get(row.submitted_by_user_id),
                approved_at=row.approved_at,
                poster_id=row.poster_id,
                poster_name=row.poster_name,
                published_at=row.published_at,
            )
            for row, thread in rows
        ],
        total=session.scalar(select(func.count(ReplyApproval.id)).where(wanted)) or 0,
        page=page,
        page_size=page_size,
    )


@limit_router.get("")
def read_limit(access: CanView) -> LimitView:
    return LimitView(daily_product_replies=saved_limit(access.session))


@limit_router.put("")
def put_limit(body: LimitBody, access: CanChangeLimit) -> LimitView:
    """How many replies that name the product each person may post in a day."""
    change_limit(access, body.daily_product_replies, body.based_on)
    access.session.commit()
    return LimitView(daily_product_replies=body.daily_product_replies)


def commit_and_view(access: Access, thread_id: uuid.UUID) -> WorkflowView:
    view = workflow_view(access.session, thread_id)
    access.session.commit()
    return view


def workflow_view(session: Session, thread_id: uuid.UUID) -> WorkflowView:
    project = find_project(session, thread_id)
    if project is None:
        return WorkflowView(
            thread_id=thread_id,
            state=state_of(session, thread_id, None, []),
            drafts=[],
            current=None,
            last_closed=None,
            daily_limit=None,
        )
    desk = read_desk(session, project)
    current = current_request(session, project.id)
    drafts = []
    for kind, draft in drafts_of(session, project.id).items():
        revision = newest_revision(session, draft)
        ready = readiness(session, desk, revision)
        state = State.VERIFIED if ready.verified else State.DRAFTED
        if current and current.draft_id == draft.id:
            state = STATE_OF_REQUEST[RequestStatus(current.status)]
        drafts.append(
            DraftState(
                draft_id=draft.id,
                kind=kind,
                revision_id=revision.id,
                revision_number=revision.number,
                state=state,
                blocked_by=[] if current else blocker_views(ready.blockers),
            )
        )
    blockers: list[Blocker] = []
    if current and current.status == RequestStatus.PENDING:
        blockers = approving_blockers(session, desk, current)
    elif current and current.status == RequestStatus.APPROVED:
        blockers = opening_blockers(session, desk, current)
    closed = session.scalar(
        select(ReplyApproval)
        .where(ReplyApproval.project_id == project.id, ReplyApproval.closed_at.is_not(None))
        .order_by(ReplyApproval.closed_at.desc())
        .limit(1)
    )
    limit = daily_limit(session, desk.identity.poster_id) if desk.identity else None
    return WorkflowView(
        thread_id=thread_id,
        state=state_of(session, thread_id, project, [draft.state for draft in drafts]),
        drafts=drafts,
        current=CurrentRequestView(
            **request_views(session, [current])[0].model_dump(),
            blocked_by=blocker_views(blockers),
        )
        if current
        else None,
        last_closed=request_views(session, [closed])[0] if closed else None,
        daily_limit=DailyLimitView(
            poster_id=desk.identity.poster_id,
            limit=limit.limit,
            published_today=limit.published_today,
            waiting=limit.waiting,
            remaining=limit.remaining,
        )
        if desk.identity and limit
        else None,
    )


def blocker_views(blockers: Iterable[Blocker]) -> list[BlockerView]:
    return [BlockerView.model_validate(blocker) for blocker in blockers]


def request_views(session: Session, rows: Iterable[ReplyApproval]) -> list[RequestView]:
    rows = list(rows)
    people = (
        person
        for row in rows
        for person in (row.submitted_by_user_id, row.approved_by_user_id, row.closed_by_user_id)
    )
    emails = emails_of(session, people)
    revisions = [row.revision_id for row in rows]
    numbers = {
        revision_id: number
        for revision_id, number in session.execute(
            select(ReplyRevision.id, ReplyRevision.number).where(ReplyRevision.id.in_(revisions))
        )
    }

    def email(person: uuid.UUID | None) -> str | None:
        return emails.get(person) if person else None

    return [
        RequestView(
            id=row.id,
            draft_id=row.draft_id,
            revision_id=row.revision_id,
            revision_number=numbers[row.revision_id],
            status=RequestStatus(row.status),
            submitted_at=row.created_at,
            submitted_by_email=email(row.submitted_by_user_id),
            approved_at=row.approved_at,
            approved_by_email=email(row.approved_by_user_id),
            text=row.text,
            outcome=Outcome(row.outcome) if row.outcome else None,
            poster=ApprovedPoster(
                id=row.poster_id,
                name=row.poster_name or "",
                reddit_username=row.reddit_username or "",
                disclosure=row.disclosure or "",
            )
            if row.poster_id
            else None,
            mentions_product=row.mentions_product,
            opened_at=row.opened_at,
            published_at=row.published_at,
            comment=row.comment,
            end_reason=EndReason(row.end_reason) if row.end_reason else None,
            closed_at=row.closed_at,
            closed_by_email=email(row.closed_by_user_id),
        )
        for row in rows
    ]


def emails_of(session: Session, user_ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    ids = {user_id for user_id in user_ids if user_id}
    # The login library's types do not know that these are columns.
    query = select(User.id, User.email).where(User.id.in_(ids))  # type: ignore
    people = session.execute(query)
    return {user_id: email for user_id, email in people}
