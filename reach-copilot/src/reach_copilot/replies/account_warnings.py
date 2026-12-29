"""What to tell a publisher before they post.

Warnings only inform. What must stop a reply is a blocker in `workflow.py`. What an account needs
differs between platforms, so the adapter answers that. We count only replies recorded here, so
the messages say so.
"""

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import AccountWarning, Platform, WarningCode
from reach_copilot.policies import ConfirmedPolicy
from reach_copilot.posters.service import PostingIdentity
from reach_copilot.replies.published_models import PublishedReply

# Our own choices.
TIME_BETWEEN_REPLIES = timedelta(minutes=10)
RECENT_REPLIES = 10
# With fewer replies, a share says nothing.
ENOUGH_REPLIES = 4


def account_warnings(
    session: Session,
    platform: Platform,
    identity: PostingIdentity,
    policy: ConfirmedPolicy | None,
    *,
    mentions_product: bool,
    now: datetime,
) -> list[AccountWarning]:
    return [
        *get_adapter(platform).account_warnings(identity.account, policy, now),
        *about_recent_replies(session, identity, mentions_product, now),
    ]


def about_recent_replies(
    session: Session, identity: PostingIdentity, mentions_product: bool, now: datetime
) -> list[AccountWarning]:
    earlier = session.execute(
        select(PublishedReply.published_at, PublishedReply.mentions_product)
        .where(PublishedReply.poster_id == identity.poster_id)
        .order_by(PublishedReply.published_at.desc())
        .limit(RECENT_REPLIES - 1)
    ).all()
    found = []
    total = len(earlier) + 1
    naming = sum(names for _, names in earlier) + 1
    if mentions_product and total >= ENOUGH_REPLIES and naming * 2 > total:
        message = (
            f"With this one, {naming} of your last {total} replies recorded here name your "
            "product. Post more replies that only help."
        )
        found.append(AccountWarning(WarningCode.TOO_MUCH_PROMOTION, message))
    if earlier and now - earlier[0].published_at < TIME_BETWEEN_REPLIES:
        minutes = int(TIME_BETWEEN_REPLIES.total_seconds() // 60)
        message = (
            f"You posted another reply less than {minutes} minutes ago. Posting quickly can look "
            "like spam, so wait a little."
        )
        found.append(AccountWarning(WarningCode.POSTING_TOO_FAST, message))
    return found
