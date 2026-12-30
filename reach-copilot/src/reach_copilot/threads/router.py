"""Listing discovered threads, adding one by link, and saving or dismissing them."""

import enum
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import Query, Request, Response
from pydantic import AfterValidator, AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import ColumnExpressionArgument, func, select
from sqlalchemy.orm import Session, selectinload

from reach_copilot.audit.actions import Action, Target, TargetType
from reach_copilot.audit.actions import ThreadAssigned as AssignmentDetails
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.notifications.kinds import Kind, ThreadAssigned
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.platforms.base import Platform
from reach_copilot.profile.router import EmptyIsNone
from reach_copilot.profile.text import one_line, subreddit_name
from reach_copilot.replies.approvals import end_request_of_thread
from reach_copilot.scoring.assessment import INTENT_LEVELS, IntentLevel, IntentType
from reach_copilot.scoring.jobs import score_added_text
from reach_copilot.scoring.models import BasedOn
from reach_copilot.scoring.rules import DimensionScore
from reach_copilot.threads.models import (
    FEED_COLUMNS,
    Feed,
    SearchFeed,
    Thread,
    ThreadFinding,
    ThreadPositionCheck,
    ThreadStatus,
)
from reach_copilot.threads.service import (
    add_by_link,
    assign_thread,
    find_thread,
    lock_thread,
    previous_positions,
)
from reach_copilot.threads.text_intake import (
    MAX_COMMENTS_LENGTH,
    MAX_POST_LENGTH,
    delete_text,
    save_text,
    thread_text,
)

router = organization_router("/threads", tags=["threads"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanAdd = Annotated[Access, allow(Permission.MANAGE_DISCOVERY)]
# Researchers sort what discovery finds; reviewers may also turn a thread down.
CanSort = Annotated[Access, allow(Permission.MANAGE_DISCOVERY, Permission.EDIT_DRAFTS)]
CanEditText = Annotated[Access, allow(Permission.EDIT_DRAFTS)]

Days = Annotated[int, Query(ge=1, le=3650)]
# About 52 weekly checks for each search.
HISTORY_SHOWN = timedelta(days=365)


class NewThread(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str


class ThreadChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: ThreadStatus


class Assignment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # A member, or null for nobody.
    user_id: uuid.UUID | None


class AssigneeView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: uuid.UUID = Field(validation_alias=AliasChoices("user_id", "id"))
    # The email address, until people can enter a name.
    name: str = Field(validation_alias=AliasChoices("name", "email"))


class ScoreView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    # From 0 to 100, and 0 when the thread is not an opportunity.
    total: int
    is_opportunity: bool
    intent_type: IntentType
    intent_level: IntentLevel
    # One sentence written by the AI. None once the pasted text it was drawn from is deleted.
    reason: str | None
    # Adds up to the total.
    breakdown: list[DimensionScore]
    based_on: BasedOn
    model: str
    prompt_version: int
    rules_version: int
    assessed_at: datetime


class ThreadView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    platform: Platform
    url: str
    community: str | None
    # Unknown until a search finds a thread that was added by link.
    title: str | None
    snippet: str | None
    posted_at: datetime | None
    status: ThreadStatus
    assignee: AssigneeView | None
    feeds: list[Feed]
    # The best place in ordinary searches, and when it was measured.
    google_position: int | None
    google_position_checked_at: datetime | None
    # The best place at the check before. None if it was not on the first page or not checked.
    previous_google_position: int | None = None
    # When it last got onto Google's first page for a search that did not show it before.
    entered_top_ten_at: datetime | None
    entered_top_ten_query: str | None
    first_seen_at: datetime
    last_seen_at: datetime
    # None until the AI has looked at it.
    score: ScoreView | None


def thread_views(session: Session, threads: Sequence[Thread]) -> list[ThreadView]:
    before = previous_positions(session, [thread.id for thread in threads])
    views = [ThreadView.model_validate(thread) for thread in threads]
    for view in views:
        view.previous_google_position = before.get(view.id)
    return views


def thread_view(session: Session, thread: Thread) -> ThreadView:
    [view] = thread_views(session, [thread])
    return view


class PositionCheckView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    checked_at: datetime
    # Empty when it was not on the first page.
    position: int | None


class FindingView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    feed: SearchFeed
    query: str
    # For fresh searches this is a place among recent results, not a Google ranking.
    position: int | None
    first_seen_at: datetime
    last_checked_at: datetime
    # The past year, oldest first. Always empty for fresh searches.
    position_history: list[PositionCheckView] = []


class ThreadDetails(ThreadView):
    found_by: list[FindingView]


class PastedText(BaseModel):
    model_config = ConfigDict(extra="forbid")

    post: str = Field(max_length=MAX_POST_LENGTH, repr=False)
    comments: str = Field(default="", max_length=MAX_COMMENTS_LENGTH, repr=False)


class ThreadTextView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    # As stored: without usernames, votes and buttons.
    post: str = Field(repr=False)
    comments: str | None = Field(repr=False)
    added_at: datetime
    # When it will be deleted, unless the thread is dismissed before.
    delete_at: datetime


class SavedThreadText(ThreadTextView):
    # Follow this job run to know when the thread is scored from the text.
    job_run_id: uuid.UUID


class ThreadPage(BaseModel):
    items: list[ThreadView]
    total: int
    page: int
    page_size: int


class ThreadSort(enum.StrEnum):
    FOUND = "found"
    POSTED = "posted"
    POSITION = "position"
    SCORE = "score"


# Each has a matching index. Unknown dates, positions and scores come last.
SORT_ORDERS: dict[ThreadSort, tuple[ColumnExpressionArgument[Any], ...]] = {
    ThreadSort.FOUND: (Thread.first_seen_at.desc(), Thread.id.desc()),
    ThreadSort.POSTED: (Thread.posted_at.desc().nulls_last(), Thread.id),
    ThreadSort.POSITION: (Thread.google_position, Thread.id),
    ThreadSort.SCORE: (Thread.score_total.desc().nulls_last(), Thread.id),
}


@router.get("")
def list_threads(
    access: CanView,
    feed: Feed | None = None,
    status: Annotated[list[ThreadStatus] | None, Query()] = None,
    community: Annotated[
        Annotated[str, AfterValidator(subreddit_name)] | None, EmptyIsNone, Query()
    ] = None,
    posted_within_days: Days | None = None,
    found_within_days: Days | None = None,
    intent_type: Annotated[list[IntentType] | None, Query()] = None,
    intent_level: Annotated[list[IntentLevel] | None, Query()] = None,
    is_opportunity: bool | None = None,
    assigned_to: uuid.UUID | None = None,
    entered_top_ten_within_days: Days | None = None,
    search: Annotated[
        Annotated[str, AfterValidator(one_line(200))] | None, EmptyIsNone, Query()
    ] = None,
    sort: ThreadSort = ThreadSort.FOUND,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 50,
) -> ThreadPage:
    """Every status is listed unless `status` is given.

    `status`, `intent_type` and `intent_level` can be repeated. The intent filters and
    `is_opportunity` leave out threads without a score.

    `posted_within_days` leaves out threads whose date is unknown.
    """
    now = datetime.now(UTC)
    query = select(Thread)
    if feed is not None:
        query = query.where(FEED_COLUMNS[feed].is_(True))
    if status:
        query = query.where(Thread.status.in_(status))
    if community is not None:
        query = query.where(Thread.community == community)
    if posted_within_days is not None:
        query = query.where(Thread.posted_at >= now - timedelta(days=posted_within_days))
    if found_within_days is not None:
        query = query.where(Thread.first_seen_at >= now - timedelta(days=found_within_days))
    if intent_type:
        query = query.where(Thread.intent_type.in_(intent_type))
    if intent_level:
        types = [kind for kind, level in INTENT_LEVELS.items() if level in intent_level]
        query = query.where(Thread.intent_type.in_(types))
    if is_opportunity is not None:
        query = query.where(Thread.is_opportunity.is_(is_opportunity))
    if assigned_to is not None:
        query = query.where(Thread.assigned_to == assigned_to)
    if entered_top_ten_within_days is not None:
        since = now - timedelta(days=entered_top_ten_within_days)
        query = query.where(Thread.entered_top_ten_at >= since)
    if search is not None:
        query = query.where(func.strpos(Thread.search_text, func.lower(search)) > 0)
    rows = access.session.scalars(
        query.options(selectinload(Thread.score), selectinload(Thread.assignee))
        .order_by(*SORT_ORDERS[sort])
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    total = len(rows)
    if page > 1 or total == page_size:  # Otherwise these are all of them.
        total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
    return ThreadPage(
        items=thread_views(access.session, rows),
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("", status_code=201, responses={200: {"description": "Already known"}})
def add_thread(body: NewThread, access: CanAdd, response: Response) -> ThreadView:
    """Add a thread by its link. One you already have is returned with status 200."""
    thread, is_new = add_by_link(access.session, body.url, now=datetime.now(UTC))
    if not is_new:
        response.status_code = 200
    view = thread_view(access.session, thread)
    access.session.commit()
    return view


@router.get("/{thread_id}")
def read_thread(thread_id: uuid.UUID, access: CanView) -> ThreadDetails:
    thread = find_thread(access.session, thread_id)
    return ThreadDetails(
        **thread_view(access.session, thread).model_dump(),
        found_by=finding_views(access.session, thread.id),
    )


def finding_views(session: Session, thread_id: uuid.UUID) -> list[FindingView]:
    findings = session.scalars(
        select(ThreadFinding)
        .where(ThreadFinding.thread_id == thread_id)
        .order_by(ThreadFinding.first_seen_at, ThreadFinding.feed, ThreadFinding.query_key)
    ).all()
    found_by = {finding.id: FindingView.model_validate(finding) for finding in findings}
    checks = session.scalars(
        select(ThreadPositionCheck)
        .where(
            ThreadPositionCheck.finding_id.in_(found_by),
            ThreadPositionCheck.checked_at >= datetime.now(UTC) - HISTORY_SHOWN,
        )
        .order_by(ThreadPositionCheck.checked_at)
    )
    for check in checks:
        found_by[check.finding_id].position_history.append(PositionCheckView.model_validate(check))
    return list(found_by.values())


@router.patch("/{thread_id}")
def change_status(thread_id: uuid.UUID, body: ThreadChanges, access: CanSort) -> ThreadView:
    """Save or dismiss a thread, or make it new again. Later searches keep this status.

    Dismissing also deletes the text that was added to the thread, for good.
    """
    thread = lock_thread(access.session, thread_id)
    thread.status = body.status
    if body.status is ThreadStatus.DISMISSED:
        delete_text(access.session, thread.id)
        end_request_of_thread(access.session, thread.id, access.user.id)
    access.session.flush()
    view = thread_view(access.session, thread)
    access.session.commit()
    return view


@router.put("/{thread_id}/assignment")
def change_assignment(thread_id: uuid.UUID, body: Assignment, access: CanSort) -> ThreadView:
    """Give the thread to one member, or to nobody. The member is told, unless it is you."""
    thread, changed = assign_thread(access.session, thread_id, body.user_id)
    if changed:
        target = Target(TargetType.THREAD, thread.id)
        record(access, Action.THREAD_ASSIGNED, target, AssignmentDetails(user_id=body.user_id))
        if body.user_id and body.user_id != access.user.id:
            # A thread can come back to the same person later, which is news again.
            notify(
                access.session,
                Kind.THREAD_ASSIGNED,
                {body.user_id},
                ThreadAssigned(thread_id=thread.id, community=thread.community),
                dedupe_key=str(uuid.uuid4()),
            )
    view = thread_view(access.session, thread)
    access.session.commit()
    return view


@router.get("/{thread_id}/text")
def read_text(thread_id: uuid.UUID, access: CanView) -> ThreadTextView:
    """The post and comments a person added. 404 `no_thread_text` means there are none."""
    find_thread(access.session, thread_id)
    return current_text(access, thread_id)


@router.put(
    "/{thread_id}/text",
    dependencies=[paid_limit("thread-text", 60, Permission.EDIT_DRAFTS)],
)
def put_text(
    thread_id: uuid.UUID, body: PastedText, access: CanEditText, request: Request
) -> SavedThreadText:
    """Save what a person copied from the thread, in place of any earlier text."""
    save_text(
        access.session,
        thread_id,
        post=body.post,
        comments=body.comments,
        keep_for=timedelta(days=request.app.state.settings.thread_text_days),
    )
    view = current_text(access, thread_id)
    access.session.commit()
    # In the background, as the job run "score_added_text". A failure there keeps the text.
    run = score_added_text.start(
        request.app.state.broker, access.session, access.user.id, str(thread_id)
    )
    return SavedThreadText(**view.model_dump(), job_run_id=run.id)


@router.delete("/{thread_id}/text", status_code=204)
def remove_text(thread_id: uuid.UUID, access: CanEditText) -> None:
    lock_thread(access.session, thread_id)
    delete_text(access.session, thread_id)
    access.session.commit()


def current_text(access: Access, thread_id: uuid.UUID) -> ThreadTextView:
    text = thread_text(access.session, thread_id)
    if text is None:
        raise ApiError(404, "no_thread_text", "No text was added to this thread.")
    return ThreadTextView.model_validate(text)
