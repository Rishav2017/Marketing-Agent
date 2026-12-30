"""Choosing which published replies the AI gets as examples of style."""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, or_, select

from reach_copilot.audit.actions import Action, StyleExampleSwitched, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.replies.published_models import PublishedReply, PublishedStatus
from reach_copilot.replies.style_examples import (
    BEST_FIRST,
    IS_ON,
    MAX_EXAMPLES,
    RULE_IN_WORDS,
    WHY_NOT,
    in_use,
    switch_example,
)

router = organization_router("/style-examples", tags=["style examples"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanReview = Annotated[Access, allow(Permission.APPROVE_DRAFTS)]


class StyleExampleView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    # Of the published reply.
    id: uuid.UUID
    thread_title: str | None
    community: str | None
    url: str
    text: str | None
    poster_name: str
    published_at: datetime
    status: PublishedStatus
    status_checked_at: datetime | None
    upvotes: int | None
    upvotes_checked_at: datetime | None
    # When a person switched it on. Null means off.
    example_since: datetime | None
    # Null if it meets the rule now. Otherwise the AI does not get it, even if it is on.
    why_not: str | None = None
    # True for the few that the AI really gets.
    in_use: bool = False


class StyleExamplePage(BaseModel):
    rule: str
    # The AI gets the best ones that are on, at most this many.
    max_in_use: int
    items: list[StyleExampleView]
    total: int
    page: int
    page_size: int


class Switch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    on: bool


@router.get("")
def list_examples(
    access: CanView,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> StyleExamplePage:
    """Every reply that meets the rule, and those that are on but no longer do. Best first."""
    wanted = or_(IS_ON, WHY_NOT.is_(None))
    rows = access.session.execute(
        select(PublishedReply, WHY_NOT)
        .where(wanted)
        .order_by(*BEST_FIRST)
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    used = ids_in_use(access)
    return StyleExamplePage(
        rule=RULE_IN_WORDS,
        max_in_use=MAX_EXAMPLES,
        items=[view_of(reply, why_not, used) for reply, why_not in rows],
        total=access.session.scalar(select(func.count(PublishedReply.id)).where(wanted)) or 0,
        page=page,
        page_size=page_size,
    )


@router.put("/{published_reply_id}")
def switch(published_reply_id: uuid.UUID, body: Switch, access: CanReview) -> StyleExampleView:
    """Switching on gives a 409 with `not_good_enough` or `reads_like_instructions`.

    Switching off always works.
    """
    reply, changed = switch_example(
        access.session, published_reply_id, on=body.on, user_id=access.user.id
    )
    if changed:
        record(
            access,
            Action.STYLE_EXAMPLE_SWITCHED,
            Target(TargetType.PUBLISHED_REPLY, published_reply_id),
            StyleExampleSwitched(on=body.on),
        )
    why_not = access.session.scalar(select(WHY_NOT).where(PublishedReply.id == reply.id))
    view = view_of(reply, why_not, ids_in_use(access))
    access.session.commit()
    return view


def ids_in_use(access: Access) -> set[uuid.UUID]:
    best = in_use().with_only_columns(PublishedReply.id).limit(MAX_EXAMPLES)
    return set(access.session.scalars(best))


def view_of(reply: PublishedReply, why_not: str | None, used: set[uuid.UUID]) -> StyleExampleView:
    view = StyleExampleView.model_validate(reply)
    return view.model_copy(update={"why_not": why_not, "in_use": reply.id in used})
