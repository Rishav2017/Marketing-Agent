"""What waits for one person, each kind with one query and only for those who can act on it."""

import enum
import uuid
from collections.abc import Callable, Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import BaseModel
from sqlalchemy import Select, func, select

from reach_copilot.discovery.fresh import find_fresh_threads
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.discovery.ranking import scan_rankings
from reach_copilot.jobs.models import UNFINISHED, JobRun, RunStatus
from reach_copilot.jobs.runs import interrupted
from reach_copilot.knowledge.models import KnowledgeSource, KnowledgeVersion, Status
from reach_copilot.models import Poster
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission
from reach_copilot.policies.meaning import recheck_due
from reach_copilot.policies.models import PolicyVersion, ProposalStatus, SavedProposal
from reach_copilot.profile.models import Subreddit
from reach_copilot.replies.approval_models import ReplyApproval, RequestStatus
from reach_copilot.replies.models import ReplyProject
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.replies.reminders import due
from reach_copilot.settings import Settings
from reach_copilot.threads.models import Thread
from reach_copilot.usage.limits import WARN_AT, effective_limit, plan_of, start_of_month
from reach_copilot.usage.meters import LABELS, MONTHLY, STANDING, Meter, count_all_records

# The rest is on the page that the group links to.
ITEMS_SHOWN = 3
SCANS = {scan_rankings.name: "ranking", find_fresh_threads.name: "fresh"}


class Kind(enum.StrEnum):
    REPLIES_TO_POST = "replies_to_post"
    REPLIES_TO_APPROVE = "replies_to_approve"
    REPLIES_TO_CHECK = "replies_to_check"
    SCANS_FAILED = "scans_failed"
    DISCOVERY_PAUSED = "discovery_paused"
    SOURCES_FAILED = "sources_failed"
    RULES_TO_CONFIRM = "rules_to_confirm"
    RULES_TO_RECHECK = "rules_to_recheck"
    USAGE_NEAR_LIMIT = "usage_near_limit"


class Item(BaseModel):
    # Of the thread, or for REPLIES_TO_CHECK of the published reply. Null for the other kinds.
    id: uuid.UUID | None = None
    # A thread's title, a source, "ranking" or "fresh", a subreddit, or what the plan limits.
    # Null for a thread without a title.
    name: str | None
    community: str | None = None
    # Why it failed, or how much is used.
    detail: str | None = None


class Group(BaseModel):
    kind: Kind
    total: int
    # At most 3, the longest waiting first.
    items: list[Item]


Found = tuple[int, list[Item]]
NOTHING: Found = (0, [])


def first_items(items: Iterable[Item]) -> Found:
    every = list(items)
    return len(every), every[:ITEMS_SHOWN]


def first_rows(access: Access, query: Select[Any]) -> Found:
    """For a query of an item's fields. Counts all rows but loads only the first."""
    rows = access.session.execute(
        query.add_columns(func.count().over().label("total")).limit(ITEMS_SHOWN)
    ).all()
    if not rows:
        return NOTHING
    return rows[0].total, [Item.model_validate(row, from_attributes=True) for row in rows]


def requests(status: RequestStatus) -> Select[Any]:
    return (
        select(Thread.id, Thread.title.label("name"), Thread.community)
        .join(ReplyProject, ReplyProject.thread_id == Thread.id)
        .join(ReplyApproval, ReplyApproval.project_id == ReplyProject.id)
        .where(ReplyApproval.status == status)
    )


def replies_to_post(access: Access) -> Found:
    """Approved for this person. Nobody else can post them."""
    return first_rows(
        access,
        requests(RequestStatus.APPROVED)
        .join(Poster, Poster.id == ReplyApproval.poster_id)
        .where(Poster.user_id == access.user.id)
        .order_by(ReplyApproval.approved_at, ReplyApproval.id),
    )


def replies_to_approve(access: Access) -> Found:
    return first_rows(
        access,
        requests(RequestStatus.PENDING).order_by(ReplyApproval.created_at, ReplyApproval.id),
    )


def replies_to_check(access: Access) -> Found:
    """The same ones this person is reminded of."""
    return first_rows(
        access,
        select(
            PublishedReply.id,
            PublishedReply.thread_title.label("name"),
            PublishedReply.community,
        )
        .where(PublishedReply.published_by_user_id == access.user.id, due(datetime.now(UTC)))
        .order_by(PublishedReply.published_at, PublishedReply.id),
    )


def scans_failed(access: Access) -> Found:
    """Kinds of scan whose newest run failed. Nothing while a new one is on its way."""
    now = datetime.now(UTC)
    newest = access.session.scalars(
        select(JobRun)
        .where(JobRun.kind.in_(SCANS))
        .distinct(JobRun.kind)
        .order_by(JobRun.kind, JobRun.created_at.desc(), JobRun.id.desc())
    )
    items = []
    for run in newest:
        # A lost run is only closed when somebody opens the page of its scan.
        is_lost = run.status in UNFINISHED and run.deadline_at <= now
        if run.status == RunStatus.FAILED or is_lost:
            message = run.error_message or interrupted().message
            items.append(Item(name=SCANS[run.kind], detail=message))
    return first_items(items)


def discovery_paused(access: Access) -> Found:
    is_paused = access.session.scalar(select(DiscoverySettings.paused))
    return (1, []) if is_paused else NOTHING


def sources_failed(access: Access) -> Found:
    return first_rows(
        access,
        select(KnowledgeSource.name, KnowledgeVersion.error_message.label("detail"))
        .join(KnowledgeVersion, KnowledgeVersion.source_id == KnowledgeSource.id)
        .where(KnowledgeVersion.status == Status.FAILED)
        .order_by(KnowledgeVersion.updated_at, KnowledgeVersion.id),
    )


def rules_to_confirm(access: Access) -> Found:
    """Subreddits whose newest pasted rules were read, but not confirmed."""
    newest = (
        select(
            SavedProposal.id,
            SavedProposal.subreddit,
            SavedProposal.status,
            SavedProposal.created_at,
        )
        .distinct(SavedProposal.subreddit)
        .order_by(SavedProposal.subreddit, SavedProposal.created_at.desc(), SavedProposal.id.desc())
        .subquery()
    )
    current = (
        select(PolicyVersion.subreddit, PolicyVersion.proposal_id)
        .distinct(PolicyVersion.subreddit)
        .order_by(PolicyVersion.subreddit, PolicyVersion.version.desc())
        .subquery()
    )
    return first_rows(
        access,
        select(newest.c.subreddit.label("name"))
        .outerjoin(current, current.c.subreddit == newest.c.subreddit)
        .where(
            newest.c.status != ProposalStatus.PENDING,
            current.c.proposal_id.is_distinct_from(newest.c.id),
        )
        .order_by(newest.c.created_at, newest.c.subreddit),
    )


def rules_to_recheck(access: Access) -> Found:
    """Only listed subreddits. The policies of others stay in force, but nobody searches there."""
    now = datetime.now(UTC)
    period = timedelta(days=Settings().policy_recheck_days)
    rows = access.session.execute(
        select(PolicyVersion.subreddit, PolicyVersion.last_reviewed_at)
        .join(Subreddit, Subreddit.key == PolicyVersion.subreddit)
        .distinct(PolicyVersion.subreddit)
        .order_by(PolicyVersion.subreddit, PolicyVersion.version.desc())
    ).all()
    overdue = [row for row in rows if recheck_due(row.last_reviewed_at, now, period)]
    overdue.sort(key=lambda row: row.last_reviewed_at)
    return first_items(Item(name=row.subreddit) for row in overdue)


def usage_near_limit(access: Access) -> Found:
    """From the same percentage at which people are notified."""
    _, plan = plan_of(access.session)
    used = count_all_records(access.session, start_of_month(datetime.now(UTC)))
    used |= {meter: count(access.session) for meter, count in STANDING.items()}
    limits = {meter: effective_limit(plan, meter) for meter in used}
    return first_items(
        Item(name=LABELS[meter], detail=how_much(meter, used[meter], limits[meter]))
        for meter in Meter
        if limits[meter] and used[meter] * 100 // limits[meter] >= min(WARN_AT)
    )


def how_much(meter: Meter, used: int, limit: int) -> str:
    if meter is Meter.KNOWLEDGE_BYTES:
        return f"{used / 1_000_000:,.1f} of {limit / 1_000_000:,.1f} MB used"
    return f"{used:,} of {limit:,} used{' this month' if meter in MONTHLY else ''}"


# The most urgent first. Any one of the permissions is enough.
CHECKS: dict[Kind, tuple[set[Permission], Callable[[Access], Found]]] = {
    Kind.REPLIES_TO_POST: ({Permission.PUBLISH_REPLIES}, replies_to_post),
    Kind.REPLIES_TO_APPROVE: ({Permission.APPROVE_DRAFTS}, replies_to_approve),
    Kind.REPLIES_TO_CHECK: ({Permission.PUBLISH_REPLIES}, replies_to_check),
    Kind.SCANS_FAILED: ({Permission.MANAGE_DISCOVERY}, scans_failed),
    Kind.DISCOVERY_PAUSED: ({Permission.MANAGE_DISCOVERY}, discovery_paused),
    Kind.SOURCES_FAILED: ({Permission.MANAGE_KNOWLEDGE}, sources_failed),
    Kind.RULES_TO_CONFIRM: ({Permission.APPROVE_POLICIES}, rules_to_confirm),
    Kind.RULES_TO_RECHECK: (
        {Permission.PROPOSE_POLICIES, Permission.APPROVE_POLICIES},
        rules_to_recheck,
    ),
    Kind.USAGE_NEAR_LIMIT: ({Permission.MANAGE_LIMITS}, usage_near_limit),
}
