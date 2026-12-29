"""How a submitted reply may move from one state to the next. The caller commits.

`STEPS` is the only list of allowed steps, and `move` the only code that changes a status. What
else must be true for a step is in `workflow.py`. This module knows nothing about drafts being
checked, so that `service.py` can end an approval when it saves an edit.
"""

import uuid
from collections.abc import Collection
from datetime import UTC, datetime

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import Action, ReplyEnded, Target, TargetType
from reach_copilot.audit.record import record_as, record_by_system
from reach_copilot.errors import ApiError
from reach_copilot.models import Person
from reach_copilot.organizations.permissions import Permission
from reach_copilot.replies.approval_models import (
    CURRENT,
    EndReason,
    ReplyApproval,
    RequestStatus,
)
from reach_copilot.replies.models import ReplyProject, ReplyRevision
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.tenancy import ORGANIZATION

# From, to, and who may do it. None as the start is a new request. Ending is not a person's
# choice: it follows from an edit, another poster or a dismissed thread.
STEPS: dict[tuple[RequestStatus | None, RequestStatus], Permission | None] = {
    (None, RequestStatus.PENDING): Permission.EDIT_DRAFTS,
    (RequestStatus.PENDING, RequestStatus.APPROVED): Permission.APPROVE_DRAFTS,
    (RequestStatus.PENDING, RequestStatus.SENT_BACK): Permission.APPROVE_DRAFTS,
    (RequestStatus.PENDING, RequestStatus.ENDED): None,
    (RequestStatus.APPROVED, RequestStatus.PUBLISHED): Permission.PUBLISH_REPLIES,
    (RequestStatus.APPROVED, RequestStatus.SENT_BACK): Permission.APPROVE_DRAFTS,
    (RequestStatus.APPROVED, RequestStatus.ENDED): None,
    (RequestStatus.PUBLISHED, RequestStatus.TRACKED): Permission.PUBLISH_REPLIES,
}

# Reading and comparing this many takes about 0.2 s. Older replies are not compared.
MAX_PAST_REPLIES = 300

BEING_POSTED = "This reply was opened to be posted today. Mark it as posted, or send it back first."


def require_step(
    now: RequestStatus | None, to: RequestStatus, permissions: Collection[Permission]
) -> None:
    if (now, to) not in STEPS:
        status = now.replace("_", " ") if now else "not submitted"
        raise ApiError(409, "wrong_state", f"This cannot be done now: the reply is {status}.")
    needs = STEPS[now, to]
    if needs is not None and needs not in permissions:
        raise ApiError(403, "not_allowed", "Your role does not allow this")


def move(
    approval: ReplyApproval, to: RequestStatus, permissions: Collection[Permission] = ()
) -> None:
    """Lock the thread first, so that steps take turns."""
    now = RequestStatus(approval.status) if approval.status else None
    require_step(now, to, permissions)
    approval.status = to


def current_request(session: Session, project_id: uuid.UUID) -> ReplyApproval | None:
    """The one request of a thread that is not over."""
    return session.scalar(
        select(ReplyApproval)
        .where(ReplyApproval.project_id == project_id, ReplyApproval.status.in_(CURRENT))
        .execution_options(populate_existing=True)
    )


def end_request(
    session: Session,
    project_id: uuid.UUID,
    reason: EndReason,
    user_id: uuid.UUID | None,
    *,
    draft_id: uuid.UUID | None = None,
    only_approved: bool = False,
) -> None:
    """End a pending or approved request, if there is one. Lock the thread first.

    With `draft_id`, only a request for that draft. Refuses with 409 `being_posted` while the
    publisher may be posting it.
    """
    approval = current_request(session, project_id)
    if approval is None or (draft_id and approval.draft_id != draft_id):
        return
    was = RequestStatus(approval.status)
    if was not in (RequestStatus.PENDING, RequestStatus.APPROVED):
        return
    if only_approved and was is not RequestStatus.APPROVED:
        return
    refuse_if_being_posted(approval)
    move(approval, RequestStatus.ENDED)
    approval.end_reason = reason
    approval.closed_at = datetime.now(UTC)
    approval.closed_by_user_id = user_id
    details = ReplyEnded(
        thread_id=session.get_one(ReplyProject, project_id).thread_id,
        draft_id=approval.draft_id,
        revision=session.get_one(ReplyRevision, approval.revision_id).number,
        was=was.value,
        reason=reason.value,
    )
    target = Target(TargetType.REPLY_APPROVAL, approval.id)
    user = session.get(Person, user_id) if user_id else None
    if user:
        organization_id = session.info[ORGANIZATION]
        record_as(user, session, organization_id, Action.REPLY_REQUEST_ENDED, target, details)
    else:
        record_by_system(session, Action.REPLY_REQUEST_ENDED, target, details)
    session.flush()


def is_being_posted(approval: ReplyApproval | None) -> bool:
    """The publisher was given the text today (UTC) and has not said yet that they posted it."""
    return (
        approval is not None
        and approval.status == RequestStatus.APPROVED
        and approval.opened_at is not None
        and approval.opened_at >= start_of_today()
    )


def refuse_if_being_posted(approval: ReplyApproval | None) -> None:
    if is_being_posted(approval):
        raise ApiError(409, "being_posted", BEING_POSTED)


def start_of_today() -> datetime:
    return datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)


def end_request_of_thread(session: Session, thread_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Nobody should post in a dismissed thread. Lock the thread first."""
    project_id = session.scalar(select(ReplyProject.id).where(ReplyProject.thread_id == thread_id))
    if project_id:
        end_request(session, project_id, EndReason.THREAD_DISMISSED, user_id)


def past_replies(session: Session, project_id: uuid.UUID) -> list[str]:
    """The organization's approved and published replies in other threads, newest first."""
    rows = session.scalars(
        select(ReplyApproval.text)
        .where(
            ReplyApproval.project_id != project_id,
            ReplyApproval.status.in_(
                [RequestStatus.APPROVED, RequestStatus.PUBLISHED, RequestStatus.TRACKED]
            ),
        )
        .order_by(ReplyApproval.approved_at.desc(), ReplyApproval.id)
        .limit(MAX_PAST_REPLIES)
    )
    # A record of a published reply outlives its approval. And an example, which the AI has seen,
    # counts however old it is.
    thread_id = select(ReplyProject.thread_id).where(ReplyProject.id == project_id)
    published = session.scalars(
        select(PublishedReply.text)
        .where(
            PublishedReply.thread_id.is_distinct_from(thread_id.scalar_subquery()),
            or_(PublishedReply.approval_id.is_(None), PublishedReply.example_since.is_not(None)),
        )
        .order_by(
            PublishedReply.example_since.desc().nulls_last(),
            PublishedReply.published_at.desc(),
            PublishedReply.id,
        )
        .limit(MAX_PAST_REPLIES)
    )
    return list(dict.fromkeys(text for text in (*rows, *published) if text is not None))


def lock_approvals(session: Session) -> None:
    """Approving and opening take turns in an organization, until commit.

    So two requests at once cannot both take the last place under the daily limit, or both
    approve the same words. Lock the thread before this, never after.
    """
    key = f"reply_approvals:{session.info[ORGANIZATION]}"
    session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(key, 0))))
