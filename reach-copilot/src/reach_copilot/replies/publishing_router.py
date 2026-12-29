"""Endpoints for handing an approved reply to its publisher and recording where they posted it.

The person pastes and posts it themselves. We never contact the platform, not even to look at the
address they give us.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from reach_copilot.errors import ApiError
from reach_copilot.models import Poster
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import AccountWarning, CommentLink, LinkProblem, WarningCode
from reach_copilot.replies.account_warnings import account_warnings
from reach_copilot.replies.approval_models import ReplyApproval, RequestStatus
from reach_copilot.replies.models import ReplyProject
from reach_copilot.replies.published_models import PublishedReply, PublishedStatus
from reach_copilot.replies.service import find_project, read_desk
from reach_copilot.replies.workflow import mark_published, open_for_publishing, start_tracking
from reach_copilot.threads.models import Thread
from reach_copilot.threads.service import find_thread

publishing_router = organization_router(
    "/threads/{thread_id}/reply/requests/{request_id}", tags=["publishing"]
)

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanPublish = Annotated[Access, allow(Permission.PUBLISH_REPLIES)]


class PostedReply(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The reply's own address on the platform. The adapter checks it.
    url: Annotated[str, Field(max_length=4_000)]


class WarningView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    code: WarningCode
    message: str


class PublishedView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    url: str
    published_at: datetime
    status: PublishedStatus
    # When a person last looked. Null while nobody has.
    status_checked_at: datetime | None


class PublishingView(BaseModel):
    # Whether the reply was approved for the signed-in person. Nobody else can post it.
    is_publisher: bool
    # For the publisher only, because they are about that person's account. They never block.
    warnings: list[WarningView]
    published: PublishedView | None


class OpenedReply(BaseModel):
    """Everything the publisher needs to post it themselves."""

    # Exactly as approved.
    text: str
    thread_url: str
    warnings: list[WarningView]


@publishing_router.get("/publishing")
def read_publishing(thread_id: uuid.UUID, request_id: uuid.UUID, access: CanView) -> PublishingView:
    session = access.session
    find_thread(session, thread_id)
    project = find_project(session, thread_id)
    approval = session.scalar(
        select(ReplyApproval).where(
            ReplyApproval.id == request_id,
            ReplyApproval.project_id == (project.id if project else None),
        )
    )
    if project is None or approval is None:
        raise ApiError(404, "not_found", "This request for approval was not found.")
    poster = session.get(Poster, approval.poster_id) if approval.poster_id else None
    is_publisher = (
        poster is not None
        and poster.user_id == access.user.id
        and Permission.PUBLISH_REPLIES in access.permissions
    )
    warnings = []
    if is_publisher and approval.status == RequestStatus.APPROVED:
        warnings = warnings_for(access, project, approval)
    published = session.scalar(
        select(PublishedReply).where(PublishedReply.approval_id == approval.id)
    )
    return PublishingView(
        is_publisher=is_publisher,
        warnings=warning_views(warnings),
        published=PublishedView.model_validate(published) if published else None,
    )


@publishing_router.post("/open")
def open_reply(thread_id: uuid.UUID, request_id: uuid.UUID, access: CanPublish) -> OpenedReply:
    """Check the approved reply once more and hand it to its publisher to post by hand.

    A refusal is a 409 with a `BlockerCode`, `wrong_state` or `cannot_post`. Opening it again is
    allowed.
    """
    session = access.session
    approval = open_for_publishing(access, thread_id, request_id)
    if approval.text is None:
        raise ValueError("The blockers report a deleted text")
    project = session.get_one(ReplyProject, approval.project_id)
    opened = OpenedReply(
        text=approval.text,
        thread_url=find_thread(session, thread_id).url,
        warnings=warning_views(warnings_for(access, project, approval)),
    )
    session.commit()
    return opened


@publishing_router.post("/publish", status_code=201)
def publish_reply(
    thread_id: uuid.UUID,
    request_id: uuid.UUID,
    body: PostedReply,
    access: CanPublish,
    request: Request,
) -> PublishedView:
    """Record that the publisher posted the reply, and where. Nothing is posted here."""
    session = access.session
    thread = find_thread(session, thread_id)
    link = find_comment(thread, body.url)
    keep_text_for = timedelta(days=request.app.state.settings.thread_text_days)
    approval = mark_published(access, thread_id, request_id, keep_text_for=keep_text_for)
    published = published_copy(thread, approval, link, access.user.id)
    session.add(published)
    session.flush()
    start_tracking(access, thread_id, request_id)
    view = PublishedView.model_validate(published)
    session.commit()
    return view


def published_copy(
    thread: Thread, approval: ReplyApproval, link: CommentLink, user_id: uuid.UUID
) -> PublishedReply:
    """The record of a reply that was just marked as published."""
    return PublishedReply(
        approval_id=approval.id,
        thread_id=thread.id,
        platform=thread.platform,
        thread_external_id=thread.external_id,
        thread_url=thread.url,
        thread_title=thread.title,
        community=thread.community,
        text=approval.text,
        fingerprint=approval.fingerprint,
        outcome=approval.outcome,
        disclosure=approval.disclosure,
        mentions_product=approval.mentions_product,
        poster_id=approval.poster_id,
        poster_name=approval.poster_name,
        reddit_username=approval.reddit_username,
        published_by_user_id=user_id,
        published_at=approval.published_at,
        comment_id=link.comment_id,
        url=link.canonical_url,
        status=PublishedStatus.UNKNOWN,
    )


def find_comment(thread: Thread, url: str) -> CommentLink:
    """Only the address is read. Whose comment it is, the publisher has to know."""
    link = get_adapter(thread.platform).parse_comment_link(url)
    if isinstance(link, LinkProblem):
        raise ApiError(422, link.reason.value, link.message)
    if link.thread.external_id != thread.external_id:
        raise ApiError(
            422, "other_thread", "This comment is in another thread. Copy the link of your reply."
        )
    return link


def warnings_for(
    access: Access, project: ReplyProject, approval: ReplyApproval
) -> list[AccountWarning]:
    desk = read_desk(access.session, project)
    if desk.identity is None:
        return []  # Then a blocker says that they cannot post.
    return account_warnings(
        access.session,
        desk.platform,
        desk.identity,
        desk.policy,
        mentions_product=bool(approval.mentions_product),
        now=datetime.now(UTC),
    )


def warning_views(warnings: list[AccountWarning]) -> list[WarningView]:
    return [WarningView.model_validate(warning) for warning in warnings]
