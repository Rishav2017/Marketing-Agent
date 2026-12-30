"""Proposing, confirming and reading subreddit policies."""

import enum
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Path, Query, Request
from fastapi.exceptions import RequestValidationError
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from sqlalchemy import func, select, union

from reach_copilot.errors import ApiError
from reach_copilot.models import Person, User
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.policies.confirm import PolicyRefusedError
from reach_copilot.policies.jobs import propose_policy
from reach_copilot.policies.meaning import ReplyTerms, recheck_due, reply_terms
from reach_copilot.policies.models import PolicyVersion, ProposalStatus, SavedProposal
from reach_copilot.policies.policy import (
    MAX_TEXT_LENGTH,
    AiContent,
    Outcome,
    SubredditPolicy,
    Topic,
    refuse_null_characters,
)
from reach_copilot.policies.recommend import Recommendation
from reach_copilot.policies.rules_text import MAX_RULES_LENGTH
from reach_copilot.policies.service import (
    confirm_proposal,
    current_version,
    find_proposal,
    start_proposal,
)
from reach_copilot.profile.models import Subreddit
from reach_copilot.profile.text import subreddit_name
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.meters import Meter

router = organization_router("/policies", tags=["policies"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
SubredditPath = Annotated[str, Path(), AfterValidator(subreddit_name)]
PageNumber = Annotated[int, Query(ge=1, le=10_000)]
PageSize = Annotated[int, Query(ge=1, le=100)]

FAILED_MESSAGE = "The AI could not read these rules. An Admin can still write the policy by hand."


class PolicyState(enum.StrEnum):
    """What is in force. A newer proposal can wait beside a confirmed policy."""

    NONE = "none"
    PROPOSED = "proposed"
    CONFIRMED = "confirmed"
    RECHECK_DUE = "recheck_due"  # confirmed and still in force


class OpenProposal(BaseModel):
    id: uuid.UUID
    status: ProposalStatus
    created_at: datetime


class SubredditSummary(BaseModel):
    subreddit: str
    # Whether it is on the profile's list. Its policy counts either way.
    listed: bool
    state: PolicyState
    # The current version, 0 if none. Send it back when confirming.
    version: int
    last_reviewed_at: datetime | None
    recheck_due_at: datetime | None
    # Two conclusions of the current version.
    outcome: Outcome | None
    ai_content: AiContent | None
    # The newest proposal, if nobody has confirmed it.
    open_proposal: OpenProposal | None


class SubredditPage(BaseModel):
    items: list[SubredditSummary]
    total: int
    page: int
    page_size: int


class VersionSummary(BaseModel):
    version: int
    outcome: Outcome
    # Empty if the person's account was deleted.
    confirmed_by: str | None
    last_reviewed_at: datetime


class VersionPage(BaseModel):
    items: list[VersionSummary]
    total: int
    page: int
    page_size: int


class VersionView(VersionSummary):
    proposal_id: uuid.UUID
    policy: SubredditPolicy
    notes: dict[Topic, str]
    rules_text: str


class SubredditView(SubredditSummary):
    current: VersionView | None
    # What a reply outside the promotional thread may do now, also without a policy.
    terms: ReplyTerms


class NewProposal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Blank for a subreddit without rules.
    rules_text: Annotated[
        str, Field(max_length=MAX_RULES_LENGTH), AfterValidator(refuse_null_characters)
    ]


class ProposalView(BaseModel):
    id: uuid.UUID
    subreddit: str
    status: ProposalStatus
    created_at: datetime
    proposed_by: str | None
    rules_text: str
    # Empty while pending.
    recommendation: Recommendation | None
    # Why there is no AI answer.
    message: str | None
    model: str | None
    prompt_version: int | None


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The version that was current when the person opened the page, 0 if none.
    version: Annotated[int, Field(ge=0)]
    policy: SubredditPolicy
    notes: dict[
        Topic,
        Annotated[str, Field(max_length=MAX_TEXT_LENGTH), AfterValidator(refuse_null_characters)],
    ] = {}


@router.get("")
def list_subreddits(
    access: CanView,
    request: Request,
    search: Annotated[str, Query(max_length=100), AfterValidator(refuse_null_characters)] = "",
    page: PageNumber = 1,
    page_size: PageSize = 50,
) -> SubredditPage:
    """Every subreddit on the profile's list or with a proposal, in alphabetical order."""
    names = union(
        select(Subreddit.key.label("name")), select(SavedProposal.subreddit.label("name"))
    ).subquery()
    wanted = select(names.c.name).where(
        names.c.name.contains(search.strip().lower(), autoescape=True)
    )
    total = access.session.scalar(select(func.count()).select_from(wanted.subquery())) or 0
    shown = access.session.scalars(
        wanted.order_by(names.c.name).limit(page_size).offset((page - 1) * page_size)
    ).all()
    return SubredditPage(
        items=summaries(access, request, shown), total=total, page=page, page_size=page_size
    )


@router.get("/{subreddit}")
def read_subreddit(subreddit: SubredditPath, access: CanView, request: Request) -> SubredditView:
    """The policy in force. A subreddit nobody has worked on yet has the state "none"."""
    [summary] = summaries(access, request, [subreddit])
    current = current_version(access.session, subreddit)
    return SubredditView(
        **summary.model_dump(),
        current=version_view(access, current) if current else None,
        terms=reply_terms(current.to_confirmed() if current else None, in_promotional_thread=False),
    )


@router.get("/{subreddit}/versions")
def list_versions(
    subreddit: SubredditPath, access: CanView, page: PageNumber = 1, page_size: PageSize = 50
) -> VersionPage:
    """Every confirmed version, newest first."""
    in_subreddit = PolicyVersion.subreddit == subreddit
    total = access.session.scalar(select(func.count(PolicyVersion.id)).where(in_subreddit)) or 0
    # The login library's types do not know that User.email is a column.
    rows = access.session.execute(
        select(  # type: ignore[call-overload]
            PolicyVersion.version,
            PolicyVersion.policy["outcome"]["value"].astext,
            User.email,
            PolicyVersion.last_reviewed_at,
        )
        .outerjoin(User, User.id == PolicyVersion.confirmed_by_user_id)
        .where(in_subreddit)
        .order_by(PolicyVersion.version.desc())
        .limit(page_size)
        .offset((page - 1) * page_size)
    )
    items = [
        VersionSummary(
            version=version, outcome=Outcome(outcome), confirmed_by=email, last_reviewed_at=reviewed
        )
        for version, outcome, email, reviewed in rows
    ]
    return VersionPage(items=items, total=total, page=page, page_size=page_size)


@router.get("/{subreddit}/versions/{version}")
def read_version(
    subreddit: SubredditPath, version: Annotated[int, Path(ge=1, le=2**31 - 1)], access: CanView
) -> VersionView:
    row = access.session.scalar(
        select(PolicyVersion).where(
            PolicyVersion.subreddit == subreddit, PolicyVersion.version == version
        )
    )
    if row is None:
        raise ApiError(404, "not_found", "This policy version was not found.")
    return version_view(access, row)


proposal_limit = paid_limit("policy-proposals", 60, Permission.PROPOSE_POLICIES)


@router.post("/{subreddit}/proposals", status_code=202, dependencies=[proposal_limit])
def propose(
    subreddit: SubredditPath,
    body: NewProposal,
    access: Annotated[Access, allow(Permission.PROPOSE_POLICIES)],
    request: Request,
) -> ProposalView:
    """Save the pasted rules and let the AI read them. Poll the proposal for the result."""
    if body.rules_text.strip():  # Without rules there is nothing to ask the AI.
        check_limit(access.session, Meter.AI_ANALYSES)
    proposal = start_proposal(access, subreddit, body.rules_text)
    view = proposal_view(access, proposal)
    access.session.commit()
    propose_policy.send_once(
        request.app.state.broker, access.organization_id, str(view.id), str(view.id)
    )
    return view


@router.get("/{subreddit}/proposals/{proposal_id}")
def read_proposal(
    subreddit: SubredditPath, proposal_id: uuid.UUID, access: CanView
) -> ProposalView:
    return proposal_view(access, find_proposal(access.session, subreddit, proposal_id))


@router.post("/{subreddit}/proposals/{proposal_id}/confirm", status_code=201)
def confirm(
    subreddit: SubredditPath,
    proposal_id: uuid.UUID,
    body: Confirmation,
    access: Annotated[Access, allow(Permission.APPROVE_POLICIES)],
) -> VersionView:
    """Confirm the policy, with or without changes. Problems name the topic they are about."""
    proposal = find_proposal(access.session, subreddit, proposal_id)
    try:
        saved = confirm_proposal(
            access, proposal, body.policy, notes=body.notes, based_on_version=body.version
        )
    except PolicyRefusedError as refused:
        raise RequestValidationError(
            [
                {
                    "type": "policy_refused",
                    "loc": ("body", "policy", problem.topic.value),
                    "msg": problem.message,
                }
                for problem in refused.problems
            ]
        ) from None
    view = version_view(access, saved)
    access.session.commit()
    return view


def summaries(access: Access, request: Request, names: Sequence[str]) -> list[SubredditSummary]:
    session = access.session
    period = timedelta(days=request.app.state.settings.policy_recheck_days)
    now = datetime.now(UTC)
    listed = set(session.scalars(select(Subreddit.key).where(Subreddit.key.in_(names))))
    current = {
        row.subreddit: row
        for row in session.execute(
            select(
                PolicyVersion.subreddit,
                PolicyVersion.version,
                PolicyVersion.proposal_id,
                PolicyVersion.last_reviewed_at,
                PolicyVersion.policy["outcome"]["value"].astext.label("outcome"),
                PolicyVersion.policy["ai_content"]["value"].astext.label("ai_content"),
            )
            .where(PolicyVersion.subreddit.in_(names))
            .distinct(PolicyVersion.subreddit)
            .order_by(PolicyVersion.subreddit, PolicyVersion.version.desc())
        )
    }
    newest = {
        row.subreddit: row
        for row in session.execute(
            select(
                SavedProposal.subreddit,
                SavedProposal.id,
                SavedProposal.status,
                SavedProposal.created_at,
            )
            .where(SavedProposal.subreddit.in_(names))
            .distinct(SavedProposal.subreddit)
            .order_by(
                SavedProposal.subreddit, SavedProposal.created_at.desc(), SavedProposal.id.desc()
            )
        )
    }

    result = []
    for name in names:
        policy, proposal = current.get(name), newest.get(name)
        if policy and proposal and policy.proposal_id == proposal.id:
            proposal = None
        if policy:
            is_due = recheck_due(policy.last_reviewed_at, now, period)
            state = PolicyState.RECHECK_DUE if is_due else PolicyState.CONFIRMED
        else:
            state = PolicyState.PROPOSED if proposal else PolicyState.NONE
        result.append(
            SubredditSummary(
                subreddit=name,
                listed=name in listed,
                state=state,
                version=policy.version if policy else 0,
                last_reviewed_at=policy.last_reviewed_at if policy else None,
                recheck_due_at=policy.last_reviewed_at + period if policy else None,
                outcome=Outcome(policy.outcome) if policy else None,
                ai_content=AiContent(policy.ai_content) if policy else None,
                open_proposal=OpenProposal(
                    id=proposal.id,
                    status=ProposalStatus(proposal.status),
                    created_at=proposal.created_at,
                )
                if proposal
                else None,
            )
        )
    return result


def version_view(access: Access, row: PolicyVersion) -> VersionView:
    confirmed = row.to_confirmed()
    return VersionView(
        version=row.version,
        outcome=confirmed.policy.outcome.value,
        confirmed_by=email_of(access, row.confirmed_by_user_id),
        last_reviewed_at=row.last_reviewed_at,
        proposal_id=row.proposal_id,
        policy=confirmed.policy,
        notes=dict(confirmed.notes),
        rules_text=row.rules_text,
    )


def proposal_view(access: Access, row: SavedProposal) -> ProposalView:
    return ProposalView(
        id=row.id,
        subreddit=row.subreddit,
        status=ProposalStatus(row.status),
        created_at=row.created_at,
        proposed_by=email_of(access, row.proposed_by_user_id),
        rules_text=row.rules_text,
        recommendation=Recommendation.model_validate(row.recommendation)
        if row.recommendation
        else None,
        message=FAILED_MESSAGE if row.status == ProposalStatus.FAILED else None,
        model=row.model,
        prompt_version=row.prompt_version,
    )


def email_of(access: Access, user_id: uuid.UUID | None) -> str | None:
    user = access.session.get(Person, user_id) if user_id else None
    return user.email if user else None
