"""From a draft to a published reply: submit, approve or send back, open to post, publish.

Every step locks the thread, checks the step in `approvals.STEPS`, and then what else must be
true. The checks read the database each time, so no screen or earlier answer is trusted.
Nothing here posts anything: a person pastes the reply on the platform themselves.

The daily limit counts, for one publisher, replies that name the product: those published today
(UTC) and those approved but not yet published. Approved ones hold their place until they are
published, sent back or ended, so a backlog cannot go out on a single day.

`open_for_publishing` and `mark_published` are for the endpoints that copy the reply and record
it as published. The limit is checked before the text is handed out, and not again when the
person reports that they posted it: refusing then would only hide a reply that is already public.
"""

import enum
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import (
    Action,
    ReplyDecided,
    ReplyLimitChanged,
    ReplyStep,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.models import OrganizationMember, Poster
from reach_copilot.notifications.kinds import ApprovalPending, Kind, ReplyApproved, ReplySentBack
from reach_copilot.notifications.notify import notify, roles_with
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission
from reach_copilot.posters.service import CannotPost, PostingIdentity, posting_identity
from reach_copilot.replies.approval_models import ReplyApproval, ReplyLimit, RequestStatus
from reach_copilot.replies.approvals import (
    current_request,
    lock_approvals,
    move,
    past_replies,
    require_step,
    start_of_today,
)
from reach_copilot.replies.checks import Check, CheckStatus, ReplyContext, check_reply
from reach_copilot.replies.checks.folding import FoldedText
from reach_copilot.replies.checks.honesty import find_statement
from reach_copilot.replies.checks.links import find_links
from reach_copilot.replies.checks.mentions import MentionKind, find_mentions
from reach_copilot.replies.models import ReplyProject, ReplyRevision
from reach_copilot.replies.service import (
    Desk,
    basis_of,
    find_draft,
    find_project,
    find_research,
    newest_revision,
    newest_verification,
    read_desk,
)
from reach_copilot.replies.verification import Outcome, fingerprint
from reach_copilot.scoring.models import ThreadScore
from reach_copilot.threads.models import ThreadContent
from reach_copilot.threads.service import find_thread, lock_thread
from reach_copilot.threads.text_intake import keep_after_publishing

DEFAULT_DAILY_LIMIT = 3


class State(enum.StrEnum):
    """How far a thread's reply is, in this order."""

    DISCOVERED = "discovered"
    ANALYZED = "analyzed"
    DRAFTED = "drafted"
    VERIFIED = "verified"
    PENDING_APPROVAL = "pending_approval"
    APPROVED = "approved"
    PUBLISHED = "published"
    TRACKED = "tracked"


STATE_OF_REQUEST = {
    RequestStatus.PENDING: State.PENDING_APPROVAL,
    RequestStatus.APPROVED: State.APPROVED,
    RequestStatus.PUBLISHED: State.PUBLISHED,
    RequestStatus.TRACKED: State.TRACKED,
}


class BlockerCode(enum.StrEnum):
    TEXT_DELETED = "text_deleted"
    NOT_VERIFIED = "not_verified"
    VERIFICATION_OUTDATED = "verification_outdated"
    NOT_CHECKED = "not_checked"
    VERIFICATION_BLOCKED = "verification_blocked"
    DRAFT_CHANGED = "draft_changed"
    MISSING_POSTER = "missing_poster"
    POSTER_CHANGED = "poster_changed"
    TOO_SIMILAR = "too_similar"
    DAILY_LIMIT = "daily_limit"


@dataclass(frozen=True)
class Blocker:
    """Why the next step is refused. The message can be shown to the user."""

    code: BlockerCode
    message: str


@dataclass(frozen=True)
class Readiness:
    """Whether one version of a draft could be approved right now, apart from the limit."""

    blockers: tuple[Blocker, ...]
    # Its verification is current and allows approval.
    verified: bool


@dataclass(frozen=True)
class DailyLimit:
    limit: int
    published_today: int
    # Approved, but not published yet.
    waiting: int

    @property
    def remaining(self) -> int:
        return max(0, self.limit - self.published_today - self.waiting)


# What is true now


def state_of(
    session: Session, thread_id: uuid.UUID, project: ReplyProject | None, drafts: Sequence[State]
) -> State:
    """`drafts` are the states of the thread's drafts."""
    if drafts:
        return max(drafts, key=list(State).index)
    analyzed = session.scalar(select(ThreadScore.id).where(ThreadScore.thread_id == thread_id))
    if analyzed or (project and find_research(session, project.id)):
        return State.ANALYZED
    return State.DISCOVERED


def readiness(session: Session, desk: Desk, revision: ReplyRevision) -> Readiness:
    problem, _ = verification_problem(session, desk, revision)
    blockers = [problem] if problem else []
    if desk.identity is None:
        message = "Choose who will post this reply. Their posting identity must be ready to use."
        blockers.append(Blocker(BlockerCode.MISSING_POSTER, message))
    # Replies approved since the verification count as well, so this is checked every time.
    if problem is None and revision.text is not None:
        context = replace(desk.context, past_replies=past_replies(session, desk.project_id))
        for result in check_reply(revision.text, context).results:
            if result.check is Check.SIMILARITY and result.status is CheckStatus.BLOCKED:
                blockers.append(Blocker(BlockerCode.TOO_SIMILAR, result.message))
    return Readiness(tuple(blockers), verified=problem is None)


def verification_problem(
    session: Session, desk: Desk, revision: ReplyRevision
) -> tuple[Blocker | None, Outcome | None]:
    if revision.text is None:
        message = "This draft was deleted with the thread's text."
        return Blocker(BlockerCode.TEXT_DELETED, message), None
    saved = newest_verification(session, revision, basis_of(desk))
    if saved is None:
        message = "This version has not been verified yet."
        return Blocker(BlockerCode.NOT_VERIFIED, message), None
    outcome = saved.verification.outcome
    if not saved.is_current:
        message = (
            "The policy, the facts, the thread or the person posting changed since this was "
            "verified. Verify it again."
        )
        return Blocker(BlockerCode.VERIFICATION_OUTDATED, message), outcome
    if not saved.verification.allows_approval_of(revision.text):
        if outcome is Outcome.NOT_CHECKED:
            message = "The verification could not be completed. Run it again."
            return Blocker(BlockerCode.NOT_CHECKED, message), outcome
        message = "The verification blocked this version. Correct what it found."
        return Blocker(BlockerCode.VERIFICATION_BLOCKED, message), outcome
    return None, outcome


def approving_blockers(session: Session, desk: Desk, approval: ReplyApproval) -> list[Blocker]:
    revision = session.get_one(ReplyRevision, approval.revision_id)
    blockers = [*newest_only(session, approval), *readiness(session, desk, revision).blockers]
    if desk.identity and revision.text and names_product(revision.text, desk.context):
        limit = daily_limit(session, desk.identity.poster_id)
        if limit.remaining == 0:
            blockers.append(limit_reached(limit.limit))
    return blockers


def opening_blockers(session: Session, desk: Desk, approval: ReplyApproval) -> list[Blocker]:
    revision = session.get_one(ReplyRevision, approval.revision_id)
    blockers = [*newest_only(session, approval), *readiness(session, desk, revision).blockers]
    if desk.identity and not is_approved_identity(approval, desk.identity):
        message = (
            "The posting identity changed since this was approved. Send the reply back and submit "
            "it again."
        )
        blockers.append(Blocker(BlockerCode.POSTER_CHANGED, message))
    if approval.mentions_product and approval.poster_id:
        limit = saved_limit(session)
        if opened_or_published_today(session, approval.poster_id, besides=approval.id) >= limit:
            blockers.append(limit_reached(limit))
    return blockers


def newest_only(session: Session, approval: ReplyApproval) -> list[Blocker]:
    """An edit ends the request, so this only guards against a mistake in our own code."""
    newest = session.scalar(
        select(ReplyRevision.id)
        .where(ReplyRevision.draft_id == approval.draft_id)
        .order_by(ReplyRevision.number.desc())
        .limit(1)
    )
    if newest == approval.revision_id:
        return []
    return [Blocker(BlockerCode.DRAFT_CHANGED, "Someone saved a newer version of this draft.")]


def is_approved_identity(approval: ReplyApproval, identity: PostingIdentity) -> bool:
    return (
        approval.poster_id,
        approval.poster_name,
        approval.reddit_username,
        approval.disclosure,
    ) == (identity.poster_id, identity.name, identity.reddit_username, identity.disclosure)


def names_product(text: str, context: ReplyContext) -> bool:
    """Whether the reply counts towards the daily limit.

    As in `check_reply`, one copy of the disclosure statement is free. An everyday word that may
    be the product's name counts, so that the limit is never missed.
    """
    folded = FoldedText(text)
    disclosures = find_statement(folded, context.disclosure or "")
    mentions = find_mentions(
        folded,
        products=[*context.product_names, *context.product_aliases],
        company=context.company_name,
        everyday_names=context.everyday_names,
        links=find_links(folded, [*context.product_names, context.company_name]).all,
    )
    return any(
        mention.kind is MentionKind.PRODUCT
        and not (disclosures and disclosures[0].contains(mention.span))
        for mention in mentions
    )


# The daily limit


def saved_limit(session: Session) -> int:
    limit = session.scalar(select(ReplyLimit.daily_product_replies))
    return DEFAULT_DAILY_LIMIT if limit is None else limit


def change_limit(access: Access, new: int, based_on: int | None = None) -> None:
    session = access.session
    lock_approvals(session)  # also makes two changes at once take turns
    old = saved_limit(session)
    if based_on is not None and based_on != old:
        raise ApiError(
            409,
            "limit_changed",
            "Someone else changed the limit. Load the latest one and try again.",
        )
    row = session.scalar(select(ReplyLimit))
    if row is None:
        row = ReplyLimit()
        session.add(row)
    row.daily_product_replies = new
    if new != old:
        record(
            access,
            Action.REPLY_LIMIT_CHANGED,
            Target(TargetType.ORGANIZATION, access.organization_id),
            ReplyLimitChanged(old=old, new=new),
        )
    session.flush()


def daily_limit(session: Session, poster_id: uuid.UUID) -> DailyLimit:
    published, waiting = session.execute(
        select(
            func.count(ReplyApproval.id).filter(ReplyApproval.published_at >= start_of_today()),
            func.count(ReplyApproval.id).filter(ReplyApproval.status == RequestStatus.APPROVED),
        ).where(ReplyApproval.poster_id == poster_id, ReplyApproval.mentions_product.is_(True))
    ).one()
    return DailyLimit(saved_limit(session), published_today=published, waiting=waiting)


def opened_or_published_today(session: Session, poster_id: uuid.UUID, *, besides: uuid.UUID) -> int:
    """An opened reply may already be posted, even if nobody has said so yet."""
    today = start_of_today()
    count = session.scalar(
        select(func.count(ReplyApproval.id)).where(
            ReplyApproval.poster_id == poster_id,
            ReplyApproval.mentions_product.is_(True),
            ReplyApproval.id != besides,
            or_(
                ReplyApproval.published_at >= today,
                and_(
                    ReplyApproval.status == RequestStatus.APPROVED,
                    ReplyApproval.opened_at >= today,
                ),
            ),
        )
    )
    return count or 0


def limit_reached(limit: int) -> Blocker:
    message = (
        f"The daily limit is {limit} replies that name your product for each person, counting "
        "approved ones that still wait to be posted. Try again tomorrow, or name no product."
    )
    return Blocker(BlockerCode.DAILY_LIMIT, message)


# Steps


def submit(
    access: Access, thread_id: uuid.UUID, draft_id: uuid.UUID, based_on: int
) -> ReplyApproval:
    """Ask for approval of a draft's newest version, which must be the one the person saw."""
    session = access.session
    require_step(None, RequestStatus.PENDING, access.permissions)
    thread = lock_thread(session, thread_id)
    draft = find_draft(session, thread_id, draft_id)
    project = session.get_one(ReplyProject, draft.project_id)
    current = current_request(session, project.id)
    if current:
        if current.published_at:
            raise ApiError(409, "already_published", "This thread already has a published reply.")
        raise ApiError(
            409, "already_submitted", "A reply for this thread is already submitted or approved."
        )
    revision = newest_revision(session, draft)
    if revision.number != based_on:
        raise ApiError(
            409, "draft_changed", "Someone saved a newer version. Load it and try again."
        )
    refuse(readiness(session, read_desk(session, project), revision).blockers)
    approval = ReplyApproval(
        id=uuid.uuid4(),
        project_id=project.id,
        draft_id=draft.id,
        revision_id=revision.id,
        status=RequestStatus.PENDING,
        submitted_by_user_id=access.user.id,
    )
    session.add(approval)
    session.flush()
    record(access, Action.REPLY_SUBMITTED, target(approval), step_details(session, approval))
    notify(
        session,
        Kind.APPROVAL_PENDING,
        members_with(session, Permission.APPROVE_DRAFTS) - {access.user.id},
        ApprovalPending(thread_id=thread_id, draft_id=draft.id, community=thread.community),
        dedupe_key=str(approval.id),
    )
    return approval


def approve(access: Access, thread_id: uuid.UUID, request_id: uuid.UUID) -> ReplyApproval:
    session = access.session
    project, approval = lock_request(session, thread_id, request_id)
    require_step(RequestStatus(approval.status), RequestStatus.APPROVED, access.permissions)
    lock_approvals(session)
    # The daily cleanup does not lock the thread. Keep it from deleting the text until the copy
    # is saved, or the copy would outlive the text it repeats.
    session.execute(
        select(ThreadContent.id)
        .where(ThreadContent.thread_id == thread_id)
        .with_for_update(read=True, key_share=True)
    )
    desk = read_desk(session, project)
    refuse(approving_blockers(session, desk, approval))
    revision = session.get_one(ReplyRevision, approval.revision_id)
    _, outcome = verification_problem(session, desk, revision)
    if desk.identity is None or revision.text is None or outcome is None:
        raise ValueError("The blockers report all of these")

    move(approval, RequestStatus.APPROVED, access.permissions)
    approval.approved_at = datetime.now(UTC)
    approval.approved_by_user_id = access.user.id
    approval.text = revision.text
    approval.fingerprint = fingerprint(revision.text)
    approval.outcome = outcome
    approval.poster_id = desk.identity.poster_id
    approval.poster_name = desk.identity.name
    approval.reddit_username = desk.identity.reddit_username
    approval.disclosure = desk.identity.disclosure
    approval.mentions_product = names_product(revision.text, desk.context)
    session.flush()
    record(access, Action.REPLY_APPROVED, target(approval), decided_details(session, approval))
    poster = session.get_one(Poster, desk.identity.poster_id)
    notify(
        session,
        Kind.REPLY_APPROVED,
        people(poster.user_id) - {access.user.id},
        ReplyApproved(thread_id=thread_id, community=desk.community),
        dedupe_key=str(approval.id),
    )
    return approval


def send_back(
    access: Access, thread_id: uuid.UUID, request_id: uuid.UUID, comment: str
) -> ReplyApproval:
    """Refuse a request, or take back an approval that is not published yet."""
    session = access.session
    _, approval = lock_request(session, thread_id, request_id)
    move(approval, RequestStatus.SENT_BACK, access.permissions)
    approval.comment = comment
    approval.closed_at = datetime.now(UTC)
    approval.closed_by_user_id = access.user.id
    session.flush()
    record(access, Action.REPLY_SENT_BACK, target(approval), step_details(session, approval))
    author = session.get_one(ReplyRevision, approval.revision_id).created_by_user_id
    notify(
        session,
        Kind.REPLY_SENT_BACK,
        people(approval.submitted_by_user_id, author) - {access.user.id},
        ReplySentBack(thread_id=thread_id, community=find_thread(session, thread_id).community),
        dedupe_key=str(approval.id),
    )
    return approval


def open_for_publishing(
    access: Access, thread_id: uuid.UUID, request_id: uuid.UUID
) -> ReplyApproval:
    """Call before giving the publisher `approval.text` to paste. The caller commits.

    Only the approved publisher gets it, and only while it could still be approved as it is.
    Opening it again is allowed.
    """
    session = access.session
    project, approval = lock_request(session, thread_id, request_id)
    require_step(RequestStatus(approval.status), RequestStatus.PUBLISHED, access.permissions)
    identity = posting_identity(access)
    if isinstance(identity, CannotPost):
        raise ApiError(409, "cannot_post", identity.message)
    require_publisher(access, approval)
    lock_approvals(session)
    refuse(opening_blockers(session, read_desk(session, project), approval))
    approval.opened_at = datetime.now(UTC)
    session.flush()
    record(access, Action.REPLY_OPENED, target(approval), decided_details(session, approval))
    return approval


def mark_published(
    access: Access, thread_id: uuid.UUID, request_id: uuid.UUID, *, keep_text_for: timedelta
) -> ReplyApproval:
    """Call when the publisher says they posted it, together with saving where. The caller commits.

    Copy what a published record needs from the returned row. A thread can have only one.
    """
    session = access.session
    _, approval = lock_request(session, thread_id, request_id)
    require_step(RequestStatus(approval.status), RequestStatus.PUBLISHED, access.permissions)
    require_publisher(access, approval)
    if approval.opened_at is None:
        raise ApiError(409, "not_opened", "Copy the approved reply first, then post it.")
    move(approval, RequestStatus.PUBLISHED, access.permissions)
    approval.published_at = datetime.now(UTC)
    session.flush()
    keep_after_publishing(session, thread_id, approval.published_at, keep_text_for)
    record(access, Action.REPLY_PUBLISHED, target(approval), decided_details(session, approval))
    return approval


def start_tracking(access: Access, thread_id: uuid.UUID, request_id: uuid.UUID) -> ReplyApproval:
    """Call once a published reply has a record whose status is followed. The caller commits."""
    _, approval = lock_request(access.session, thread_id, request_id)
    move(approval, RequestStatus.TRACKED, access.permissions)
    access.session.flush()
    return approval


def lock_request(
    session: Session, thread_id: uuid.UUID, request_id: uuid.UUID
) -> tuple[ReplyProject, ReplyApproval]:
    lock_thread(session, thread_id)
    project = find_project(session, thread_id)
    approval = session.scalar(
        select(ReplyApproval)
        .where(
            ReplyApproval.id == request_id,
            ReplyApproval.project_id == (project.id if project else None),
        )
        .execution_options(populate_existing=True)
    )
    if project is None or approval is None:
        raise ApiError(404, "not_found", "This request for approval was not found.")
    return project, approval


def require_publisher(access: Access, approval: ReplyApproval) -> None:
    poster = access.session.get(Poster, approval.poster_id) if approval.poster_id else None
    if poster is None or poster.user_id != access.user.id:
        raise ApiError(
            403, "not_the_publisher", "Only the person it was approved for can post this reply."
        )


def refuse(blockers: Sequence[Blocker]) -> None:
    if blockers:
        raise ApiError(409, blockers[0].code, blockers[0].message)


# Records and people


def target(approval: ReplyApproval) -> Target:
    return Target(TargetType.REPLY_APPROVAL, approval.id)


def step_details(session: Session, approval: ReplyApproval) -> ReplyStep:
    return ReplyStep(
        thread_id=session.get_one(ReplyProject, approval.project_id).thread_id,
        draft_id=approval.draft_id,
        revision=session.get_one(ReplyRevision, approval.revision_id).number,
    )


def decided_details(session: Session, approval: ReplyApproval) -> ReplyDecided:
    if approval.poster_id is None or approval.fingerprint is None or approval.outcome is None:
        raise ValueError("Only an approved reply has these details")
    return ReplyDecided(
        **step_details(session, approval).model_dump(),
        poster_id=approval.poster_id,
        fingerprint=approval.fingerprint,
        verification=approval.outcome,
    )


def members_with(session: Session, permission: Permission) -> set[uuid.UUID]:
    return set(
        session.scalars(
            select(OrganizationMember.user_id).where(
                OrganizationMember.roles.overlap(roles_with(permission))
            )
        )
    )


def people(*user_ids: uuid.UUID | None) -> set[uuid.UUID]:
    return {user_id for user_id in user_ids if user_id}
