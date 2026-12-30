"""Listing published replies, and recording what a person saw when they looked at one."""

import enum
import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Any

from fastapi import Query
from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import ColumnElement, ColumnExpressionArgument, func, select

from reach_copilot.models import OrganizationMember, Person
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.router import EmptyIsNone
from reach_copilot.profile.text import one_line, subreddit_name
from reach_copilot.replies.published_models import (
    PublishedReply,
    PublishedReplyCheck,
    PublishedStatus,
)
from reach_copilot.replies.status_checks import find_published, record_check
from reach_copilot.threads.models import SearchFeed, Thread
from reach_copilot.threads.router import FindingView, finding_views

router = organization_router("/published-replies", tags=["published replies"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanPublish = Annotated[Access, allow(Permission.PUBLISH_REPLIES)]

# A person looks a few times. The rest stays in the database.
CHECKS_SHOWN = 100


class NewCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: PublishedStatus
    # Null if they did not see a number.
    upvotes: int | None = None
    # When they looked. Null means now.
    checked_at: AwareDatetime | None = None


class CheckView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    status: PublishedStatus
    upvotes: int | None
    checked_at: datetime
    # None once they left the organization.
    checked_by_email: str | None = None


class PublishedSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    # Null if our own row for the thread is gone. The other thread fields are a copy.
    thread_id: uuid.UUID | None
    thread_title: str | None
    thread_url: str
    community: str | None
    # Of the reply itself.
    url: str
    poster_id: uuid.UUID
    poster_name: str
    published_at: datetime
    # The newest a person told us, and when they looked. "unknown" without a date: nobody has.
    status: PublishedStatus
    status_checked_at: datetime | None
    upvotes: int | None
    upvotes_checked_at: datetime | None
    # The thread's best place in ordinary searches. Without a date it was never checked. With a
    # date and no position it was not on the first page.
    google_position: int | None = None
    google_position_checked_at: datetime | None = None


class PublishedDetails(PublishedSummary):
    # Null only if the text had to be deleted before the reply was recorded.
    text: str | None
    disclosure: str
    mentions_product: bool
    reddit_username: str
    # Newest first, at most 100.
    checks: list[CheckView]
    # One for each search that ranks this thread, with the past year's checks, oldest first.
    positions: list[FindingView]


class PublishedPage(BaseModel):
    items: list[PublishedSummary]
    total: int
    page: int
    page_size: int


class PublisherChoice(BaseModel):
    poster_id: uuid.UUID
    name: str


class FilterChoices(BaseModel):
    """What appears in the published replies, so what the list can be filtered by."""

    communities: list[str]
    publishers: list[PublisherChoice]


class PublishedSort(enum.StrEnum):
    PUBLISHED = "published"
    UPVOTES = "upvotes"
    POSITION = "position"
    # Never checked first, then the longest ago.
    NEEDS_CHECK = "needs_check"


SORT_ORDERS: dict[PublishedSort, tuple[ColumnExpressionArgument[Any], ...]] = {
    PublishedSort.PUBLISHED: (PublishedReply.published_at.desc(), PublishedReply.id),
    PublishedSort.UPVOTES: (PublishedReply.upvotes.desc().nulls_last(), PublishedReply.id),
    PublishedSort.POSITION: (Thread.google_position.nulls_last(), PublishedReply.id),
    PublishedSort.NEEDS_CHECK: (
        PublishedReply.status_checked_at.nulls_first(),
        PublishedReply.published_at,
        PublishedReply.id,
    ),
}


@router.get("")
def list_published(
    access: CanView,
    status: Annotated[list[PublishedStatus] | None, Query()] = None,
    community: Annotated[
        Annotated[str, AfterValidator(subreddit_name)] | None, EmptyIsNone, Query()
    ] = None,
    poster_id: uuid.UUID | None = None,
    published_from: date | None = None,
    published_to: date | None = None,
    search: Annotated[
        Annotated[str, AfterValidator(one_line(200))] | None, EmptyIsNone, Query()
    ] = None,
    sort: PublishedSort = PublishedSort.PUBLISHED,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> PublishedPage:
    """`status` can be repeated. Both dates are whole days in UTC and are included.

    `search` looks in the thread's title and the reply's text.
    """
    wanted: list[ColumnElement[bool]] = []
    if status:
        wanted.append(PublishedReply.status.in_(status))
    if community is not None:
        wanted.append(PublishedReply.community == community)
    if poster_id is not None:
        wanted.append(PublishedReply.poster_id == poster_id)
    if published_from is not None:
        wanted.append(PublishedReply.published_at >= start_of(published_from))
    if published_to is not None:
        # Not the start of the next day, because the last date there is has none.
        wanted.append(PublishedReply.published_at <= start_of(published_to) + ALMOST_A_DAY)
    if search is not None:
        words = func.concat_ws("\n", PublishedReply.thread_title, PublishedReply.text)
        wanted.append(func.strpos(func.lower(words), func.lower(search)) > 0)
    rows = access.session.execute(
        select(PublishedReply, Thread)
        .outerjoin(Thread, Thread.id == PublishedReply.thread_id)
        .where(*wanted)
        .order_by(*SORT_ORDERS[sort])
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    total = access.session.scalar(select(func.count(PublishedReply.id)).where(*wanted)) or 0
    return PublishedPage(
        items=[summary(reply, thread) for reply, thread in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


ALMOST_A_DAY = timedelta(days=1) - timedelta(microseconds=1)


def start_of(day: date) -> datetime:
    return datetime.combine(day, time(), UTC)


def summary(reply: PublishedReply, thread: Thread | None) -> PublishedSummary:
    view = PublishedSummary.model_validate(reply)
    if thread is not None:
        view.google_position = thread.google_position
        view.google_position_checked_at = thread.google_position_checked_at
    return view


# Above the next endpoint, which would take "filters" for an id.
@router.get("/filters")
def read_filters(access: CanView) -> FilterChoices:
    session = access.session
    communities = session.scalars(
        select(PublishedReply.community)
        .where(PublishedReply.community.is_not(None))
        .distinct()
        .order_by(PublishedReply.community)
    )
    # A poster's name can change, so take the one of their latest reply.
    publishers = session.execute(
        select(PublishedReply.poster_id, PublishedReply.poster_name)
        .distinct(PublishedReply.poster_id)
        .order_by(PublishedReply.poster_id, PublishedReply.published_at.desc())
    )
    choices = [PublisherChoice(poster_id=poster_id, name=name) for poster_id, name in publishers]
    return FilterChoices(
        communities=[community for community in communities if community],
        publishers=sorted(choices, key=lambda choice: choice.name.casefold()),
    )


@router.get("/{published_reply_id}")
def read_published(published_reply_id: uuid.UUID, access: CanView) -> PublishedDetails:
    session = access.session
    reply = find_published(session, published_reply_id)
    thread = session.get(Thread, reply.thread_id) if reply.thread_id else None
    findings = finding_views(session, thread.id) if thread else []
    checks = session.scalars(
        select(PublishedReplyCheck)
        .where(PublishedReplyCheck.published_reply_id == reply.id)
        .order_by(PublishedReplyCheck.checked_at.desc(), PublishedReplyCheck.created_at.desc())
        .limit(CHECKS_SHOWN)
    ).all()
    return PublishedDetails(
        **summary(reply, thread).model_dump(),
        text=reply.text,
        disclosure=reply.disclosure,
        mentions_product=reply.mentions_product,
        reddit_username=reply.reddit_username,
        checks=check_views(access, checks),
        positions=[finding for finding in findings if finding.feed is SearchFeed.RANKING],
    )


@router.post("/{published_reply_id}/checks", status_code=201)
def add_check(published_reply_id: uuid.UUID, body: NewCheck, access: CanPublish) -> CheckView:
    """Record what the signed-in person saw on the platform.

    A 422 has the code `invalid_upvotes`, `check_in_the_future` or `check_before_publishing`.
    """
    check = record_check(
        access.session,
        published_reply_id,
        status=body.status,
        upvotes=body.upvotes,
        checked_at=body.checked_at,
        user_id=access.user.id,
    )
    [view] = check_views(access, [check])
    access.session.commit()
    return view


def check_views(access: Access, checks: Sequence[PublishedReplyCheck]) -> list[CheckView]:
    people = {check.checked_by_user_id for check in checks}
    # Only members: whoever left is not looked up any more.
    members = access.session.scalars(
        select(Person)
        .join(OrganizationMember, OrganizationMember.user_id == Person.id)
        .where(OrganizationMember.user_id.in_(people))
    )
    emails = {user.id: user.email for user in members}
    return [
        CheckView.model_validate(check).model_copy(
            update={"checked_by_email": emails.get(check.checked_by_user_id)}
        )
        for check in checks
    ]
