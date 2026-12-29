"""What a person saw when they looked at a published reply: its status and upvotes.

People enter both by hand, and we never look ourselves. `record_check` is the only code that changes
them. It does not commit: the caller does.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.models import OrganizationMember
from reach_copilot.notifications.kinds import Kind, ReplyRemoved
from reach_copilot.notifications.notify import notify, roles_with
from reach_copilot.organizations.permissions import Permission
from reach_copilot.platforms import get_adapter
from reach_copilot.replies.published_models import (
    PublishedReply,
    PublishedReplyCheck,
    PublishedStatus,
)

# Far beyond any real comment, and well inside what the column holds.
MIN_UPVOTES, MAX_UPVOTES = -1_000_000, 1_000_000
# A person's clock can be a little ahead of ours.
CLOCK_DIFFERENCE = timedelta(minutes=5)


def find_published(session: Session, published_reply_id: uuid.UUID) -> PublishedReply:
    reply = session.get(PublishedReply, published_reply_id)
    if reply is None:
        raise ApiError(404, "not_found", "This published reply was not found.")
    return reply


def record_check(
    session: Session,
    published_reply_id: uuid.UUID,
    *,
    status: PublishedStatus,
    upvotes: int | None,
    user_id: uuid.UUID,
    checked_at: datetime | None = None,
) -> PublishedReplyCheck:
    """Add a check to the history. The reply then shows the newest one.

    The caller makes sure that this person may publish. `checked_at` is when they looked; without
    it, now. Of two checks for the same moment, the later recorded one counts.
    """
    if upvotes is not None and not MIN_UPVOTES <= upvotes <= MAX_UPVOTES:
        raise ApiError(422, "invalid_upvotes", "Enter the number of upvotes shown on the reply.")
    now = datetime.now(UTC)
    checked_at = checked_at or now
    if checked_at > now + CLOCK_DIFFERENCE:
        raise ApiError(422, "check_in_the_future", "Choose a day that is not in the future.")
    checked_at = min(checked_at, now)

    # Two checks at once take turns, so the reply always shows the newest.
    reply = session.scalar(
        select(PublishedReply)
        .where(PublishedReply.id == published_reply_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if reply is None:
        raise ApiError(404, "not_found", "This published reply was not found.")
    adapter = get_adapter(reply.platform)
    if status not in adapter.reply_statuses:
        raise ApiError(422, "invalid_status", "Replies on this platform cannot have this status.")
    if upvotes is not None and not adapter.has_upvotes:
        raise ApiError(422, "invalid_upvotes", "Replies on this platform have no upvotes.")
    if checked_at < reply.published_at:
        raise ApiError(
            422, "check_before_publishing", "Choose a day after the reply was published."
        )

    check = PublishedReplyCheck(
        published_reply_id=reply.id,
        status=status,
        upvotes=upvotes,
        checked_at=checked_at,
        checked_by_user_id=user_id,
    )
    session.add(check)
    was_removed = reply.status == PublishedStatus.REMOVED
    if reply.status_checked_at is None or checked_at >= reply.status_checked_at:
        reply.status = status
        reply.status_checked_at = checked_at
    if upvotes is not None and (
        reply.upvotes_checked_at is None or checked_at >= reply.upvotes_checked_at
    ):
        reply.upvotes = upvotes
        reply.upvotes_checked_at = checked_at
    session.flush()
    if reply.status == PublishedStatus.REMOVED and not was_removed:
        tell_about_removal(session, reply, check)
    return check


def tell_about_removal(session: Session, reply: PublishedReply, check: PublishedReplyCheck) -> None:
    """Tell the publisher and everyone who approves replies, except the person who saw it."""
    approvers = session.scalars(
        select(OrganizationMember.user_id).where(
            OrganizationMember.roles.overlap(roles_with(Permission.APPROVE_DRAFTS))
        )
    )
    notify(
        session,
        Kind.REPLY_REMOVED,
        {*approvers, reply.published_by_user_id} - {check.checked_by_user_id},
        ReplyRemoved(published_reply_id=reply.id, community=reply.community),
        dedupe_key=str(check.id),
    )
