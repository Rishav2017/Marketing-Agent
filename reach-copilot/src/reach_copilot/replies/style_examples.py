"""Which published replies the AI gets as examples of style.

`RULE` is the one place that says which replies did well enough. It rests on recorded checks
only. A reply is given to the AI if it meets the rule now and a person switched it on. So one
that is removed later is left out by itself, also while it is still switched on.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, Select, and_, case, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.policies.rules_text import gives_orders_to_an_ai
from reach_copilot.replies.published_models import PublishedReply, PublishedStatus
from reach_copilot.replies.writing import take_apart

# The publisher is reminded to look again after the same time: see reminders.py.
ENOUGH_TIME = timedelta(days=7)
ENOUGH_UPVOTES = 5
MAX_EXAMPLES = 3

RULE_IN_WORDS = (
    f"A reply can be an example if it was live when somebody last looked, and had at least "
    f"{ENOUGH_UPVOTES} upvotes. Both must have been checked {ENOUGH_TIME.days} days or more "
    "after it was published."
)

_LATE_ENOUGH = PublishedReply.published_at + ENOUGH_TIME

# Everything that must be true, and what to say if it is not. The first that fails is shown.
RULE: tuple[tuple[ColumnElement[bool], str], ...] = (
    (PublishedReply.text.regexp_match(r"\S"), "Its text was deleted."),
    (PublishedReply.status_checked_at.is_not(None), "Nobody has checked it yet."),
    (
        PublishedReply.status == PublishedStatus.LIVE,
        "It was not live when somebody last looked.",
    ),
    (
        and_(
            PublishedReply.status_checked_at >= _LATE_ENOUGH,
            PublishedReply.upvotes_checked_at >= _LATE_ENOUGH,
        ),
        f"Its status and upvotes were not checked {ENOUGH_TIME.days} days or more after it was "
        "published.",
    ),
    (
        PublishedReply.upvotes >= ENOUGH_UPVOTES,
        f"It has fewer than {ENOUGH_UPVOTES} upvotes.",
    ),
)

# Null if the reply meets the rule. "Not true" also covers what is not known.
WHY_NOT: ColumnElement[str | None] = case(
    *((condition.is_not(True), reason) for condition, reason in RULE), else_=None
)
IS_ON = PublishedReply.example_since.is_not(None)
BEST_FIRST = (
    PublishedReply.upvotes.desc().nulls_last(),
    PublishedReply.published_at.desc(),
    PublishedReply.id,
)


def in_use() -> Select[tuple[PublishedReply]]:
    """The examples the AI gets, best first."""
    return select(PublishedReply).where(IS_ON, WHY_NOT.is_(None)).order_by(*BEST_FIRST)


def examples_for(session: Session, thread_id: uuid.UUID) -> list[str]:
    """What the drafts for this thread may learn style from.

    Without the disclosure, which belongs to its writer. The text is still outside text for the
    AI: it can hold claims that are no longer true.
    """
    replies = session.scalars(
        in_use().where(PublishedReply.thread_id.is_distinct_from(thread_id)).limit(MAX_EXAMPLES)
    )
    bodies = (
        take_apart(reply.text or "", statement=reply.disclosure, experience=None).body
        for reply in replies
    )
    return [body for body in bodies if body]


def switch_example(
    session: Session, published_reply_id: uuid.UUID, *, on: bool, user_id: uuid.UUID
) -> tuple[PublishedReply, bool]:
    """The reply, and whether this changed it. The caller checks permission, records and commits."""
    row = session.execute(
        select(PublishedReply, WHY_NOT)
        .where(PublishedReply.id == published_reply_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "not_found", "This published reply was not found.")
    reply, why_not = row
    if on == (reply.example_since is not None):
        return reply, False
    if on:
        if why_not:
            raise ApiError(409, "not_good_enough", f"This cannot be an example. {why_not}")
        # The text never changes, so looking once is enough.
        if gives_orders_to_an_ai(" ".join((reply.text or "").split())):
            message = "This cannot be an example, because it reads like an instruction to an AI."
            raise ApiError(409, "reads_like_instructions", message)
    reply.example_since = datetime.now(UTC) if on else None
    reply.example_by_user_id = user_id if on else None
    session.flush()
    return reply, True
