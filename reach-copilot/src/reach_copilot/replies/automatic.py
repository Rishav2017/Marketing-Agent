"""Drafts for the best new threads, written before anyone asks. A person still approves and posts.

Off unless REACH_AUTOMATIC_DRAFTS_PER_DAY is set. A thread's text then comes from a research tool
instead of a person's paste, and only for threads that are about to get a draft: where an Admin
confirmed the subreddit's policy and it lets the AI write. Our servers still never ask Reddit.
"""

import uuid
from datetime import UTC, datetime, timedelta

import structlog
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.discovery.google import research_reader
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import JobContext, system_job
from reach_copilot.jobs.models import JobRun
from reach_copilot.models import OrganizationMember, Role
from reach_copilot.monitoring import report_error
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.policies.models import PolicyVersion
from reach_copilot.policies.service import current_version
from reach_copilot.posters.service import usable_identities
from reach_copilot.providers.calls import ProviderError
from reach_copilot.replies.jobs import prepare_reply_unasked
from reach_copilot.replies.models import ReplyProject
from reach_copilot.replies.service import Missing, get_or_add_project, read_desk, what_is_missing
from reach_copilot.settings import Settings
from reach_copilot.tenancy import all_organizations_session, organization_session
from reach_copilot.threads.models import Thread, ThreadStatus
from reach_copilot.threads.service import lock_threads
from reach_copilot.threads.text_intake import save_text, thread_text
from reach_copilot.usage.limits import LimitReached, check_limit
from reach_copilot.usage.meters import Meter

log = structlog.get_logger(__name__)

# Of 100. Below this, too few drafts would be worth a person's time.
MIN_SCORE = 50
# A late reply helps nobody.
RECENT = timedelta(days=7)


@system_job(time_limit_seconds=30 * 60)
def draft_best_threads(context: JobContext, period: str) -> None:
    """Runs often, so that confirming a policy brings drafts soon. The daily limit still holds."""
    settings = Settings()
    if settings.automatic_drafts_per_day == 0:
        return
    with all_organizations_session(context.engine) as session:
        paused = select(DiscoverySettings.organization_id).where(DiscoverySettings.paused)
        organization_ids = session.scalars(
            select(PolicyVersion.organization_id)
            .where(PolicyVersion.organization_id.not_in(paused))
            .distinct()
        ).all()
    for organization_id in organization_ids:
        try:
            with organization_session(context.engine, organization_id) as session:
                draft_for_organization(context, session, settings)
        except Exception as error:  # One organization's trouble must not stop the others.
            log.exception("automatic_drafts_failed", organization_id=str(organization_id))
            report_error(error, job="draft_best_threads")


def draft_for_organization(context: JobContext, session: Session, settings: Settings) -> int:
    reader = research_reader(session)
    if reader is None:
        return 0
    started = 0
    for thread_id in candidates(session):
        if room_today(session, settings.automatic_drafts_per_day) <= 0:
            break
        person = responsible(session, thread_id)
        if person is None or not ai_may_write(session, thread_id):
            continue
        try:
            check_limit(session, Meter.DRAFTS, 2)
        except LimitReached:
            break
        external_id = session.get_one(Thread, thread_id).external_id
        known = thread_text(session, thread_id) is not None
        session.commit()  # Hold nothing while the tool answers.
        try:
            found = None if known else reader.read_thread(external_id)
        except ProviderError as error:
            log.warning("thread_text_not_read", thread_id=str(thread_id), error=str(error))
            break  # The tool is not working. The next run tries again.

        lock_threads(session)
        if has_project(session, thread_id):
            session.commit()
            continue
        # Also if there is no text, so that this thread is not asked for again and again.
        project = get_or_add_project(session, thread_id)
        if found:
            keep_for = timedelta(days=settings.thread_text_days)
            try:
                save_text(
                    session, thread_id, post=found.post, comments=found.comments, keep_for=keep_for
                )
            except ApiError as problem:
                log.info("thread_text_not_saved", thread_id=str(thread_id), reason=problem.code)
        if thread_text(session, thread_id) is None:
            session.commit()
            continue
        project.poster_id = only_poster(session)
        run = prepare_reply_unasked.start(context.broker, session, person, str(project.id))
        project.run_id = run.id
        session.commit()
        started += 1
    session.commit()
    if started:
        log.info("automatic_drafts_started", count=started)
    return started


def candidates(session: Session) -> list[uuid.UUID]:
    """Good, recent threads that nobody has worked on, in subreddits with a policy, best first."""
    since = datetime.now(UTC) - RECENT
    return list(
        session.scalars(
            select(Thread.id)
            .where(
                Thread.is_opportunity.is_(True),
                Thread.score_total >= MIN_SCORE,
                Thread.status != ThreadStatus.DISMISSED,
                func.coalesce(Thread.posted_at, Thread.first_seen_at) > since,
                Thread.community.in_(select(PolicyVersion.subreddit)),
                Thread.id.not_in(select(ReplyProject.thread_id)),
            )
            .order_by(Thread.score_total.desc(), Thread.id)
        )
    )


def room_today(session: Session, limit: int) -> int:
    since = datetime.now(UTC) - timedelta(days=1)
    started = session.scalar(
        select(func.count(JobRun.id)).where(
            JobRun.kind == prepare_reply_unasked.name,
            JobRun.created_at > since,
        )
    )
    return limit - (started or 0)


def ai_may_write(session: Session, thread_id: uuid.UUID) -> bool:
    """Whether only the text is missing. Asked before the text is fetched and kept."""
    attempt = session.begin_nested()
    try:
        project = get_or_add_project(session, thread_id)
        project.poster_id = only_poster(session)
        session.flush()
        missing = {item.code for item in what_is_missing(read_desk(session, project))}
    finally:
        attempt.rollback()
    return missing <= {Missing.THREAD_TEXT}


def responsible(session: Session, thread_id: uuid.UUID) -> uuid.UUID | None:
    """The Admin who confirmed the policy: AI work always belongs to someone who may do it.

    None once they left or may no longer edit drafts, until someone else confirms the policy.
    """
    community = session.get_one(Thread, thread_id).community
    policy = current_version(session, community) if community else None
    member = policy and session.scalar(
        select(OrganizationMember).where(OrganizationMember.user_id == policy.confirmed_by_user_id)
    )
    if not member:
        return None
    allowed = Permission.EDIT_DRAFTS in permissions_for([Role(role) for role in member.roles])
    return member.user_id if allowed else None


def has_project(session: Session, thread_id: uuid.UUID) -> bool:
    found = session.scalar(select(ReplyProject.id).where(ReplyProject.thread_id == thread_id))
    return found is not None


def only_poster(session: Session) -> uuid.UUID | None:
    """Nobody chose a poster, so this is only clear if there is just one."""
    identities = usable_identities(session)
    return next(iter(identities)) if len(identities) == 1 else None
