"""Listing, adding, editing and deactivating posting identities.

A publisher sees and changes only their own. Owners and admins manage all of them.
"""

import re
import uuid
from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import Query
from fastapi.exceptions import RequestValidationError
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import (
    Action,
    PosterChanged,
    PosterDetails,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.models import OrganizationMember, Poster, Role
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.posters.disclosure import check_disclosure
from reach_copilot.posters.service import Reason, account_of, employer_name, find_problem
from reach_copilot.profile.text import one_line
from reach_copilot.team.members import PageSize, PageStart
from reach_copilot.team.rules import find_member

router = organization_router("/posters", tags=["posting identities"])

CanUsePosters = Annotated[Access, allow(Permission.MANAGE_TEAM, Permission.PUBLISH_REPLIES)]
CanManagePosters = Annotated[Access, allow(Permission.MANAGE_TEAM)]


def reddit_username(text: str) -> str:
    name = re.sub(r"^/?(?:u|user)/", "", text.strip(), flags=re.IGNORECASE)
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,20}", name):
        raise ValueError(
            "Enter a Reddit username: 3 to 20 letters, numbers, dashes or underscores."
        )
    return name


PersonName = Annotated[str, AfterValidator(one_line(200))]
JobTitle = Annotated[str, AfterValidator(one_line(100))]
RedditUsername = Annotated[str, AfterValidator(reddit_username)]


class AccountFacts(BaseModel):
    """What the person sees on their own Reddit profile today. Both empty clears them."""

    model_config = ConfigDict(extra="forbid")

    age_days: Annotated[int, Field(strict=True, ge=0, le=20_000)] | None
    karma: Annotated[int, Field(strict=True, ge=-1_000_000, le=2_000_000_000)] | None


class NewPoster(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The member who will post. Leave it out for yourself.
    user_id: uuid.UUID | None = None
    name: PersonName
    job_title: JobTitle
    reddit_username: RedditUsername
    disclosure: str
    account: AccountFacts | None = None


class PosterChanges(BaseModel):
    """Only the fields that are sent change."""

    model_config = ConfigDict(extra="forbid")

    name: PersonName | None = None
    job_title: JobTitle | None = None
    reddit_username: RedditUsername | None = None
    disclosure: str | None = None
    account: AccountFacts | None = None

    @field_validator("*", mode="before")
    @classmethod
    def refuse_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("This cannot be removed. Leave it out to keep it as it is.")
        return value


class AccountView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    age_days: int | None
    karma: int | None
    entered_on: date


class ProblemView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    reason: Reason
    message: str


class PosterView(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID | None
    name: str
    job_title: str | None
    reddit_username: str
    disclosure: str | None
    account: AccountView | None
    active: bool
    # Why nobody can post as this now. Empty when its person can.
    problem: ProblemView | None
    created_at: datetime
    updated_at: datetime


class PosterPage(BaseModel):
    items: list[PosterView]
    total: int


def poster_view(poster: Poster, roles: list[str] | None, employer: str) -> PosterView:
    permissions = None if roles is None else permissions_for(Role(role) for role in roles)
    account = account_of(poster)
    problem = find_problem(poster, permissions, employer)
    return PosterView(
        id=poster.id,
        user_id=poster.user_id,
        name=poster.name,
        job_title=poster.job_title,
        reddit_username=poster.reddit_username,
        disclosure=poster.disclosure,
        account=AccountView.model_validate(account) if account else None,
        active=poster.active,
        problem=ProblemView.model_validate(problem) if problem else None,
        created_at=poster.created_at,
        updated_at=poster.updated_at,
    )


@router.get("")
def list_posters(
    access: CanUsePosters,
    active: Annotated[bool | None, Query(description="Leave out for all")] = None,
    limit: PageSize = 50,
    offset: PageStart = 0,
) -> PosterPage:
    """By name. People who left stay in the list, because past replies refer to them."""
    query = select(Poster)
    if not is_manager(access):
        query = query.where(Poster.user_id == access.user.id)
    if active is not None:
        query = query.where(Poster.active.is_(active))
    total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
    rows = access.session.execute(
        query.outerjoin(OrganizationMember, OrganizationMember.user_id == Poster.user_id)
        .add_columns(OrganizationMember.roles)
        .order_by(func.lower(Poster.name), Poster.id)
        .limit(limit)
        .offset(offset)
    )
    employer = employer_name(access.session)
    return PosterPage(
        items=[poster_view(poster, roles, employer) for poster, roles in rows], total=total
    )


@router.post("", status_code=201)
def add_poster(body: NewPoster, access: CanUsePosters) -> PosterView:
    user_id = body.user_id or access.user.id
    if user_id != access.user.id and not is_manager(access):
        raise ApiError(403, "not_allowed", "Only an owner or admin can add someone else")
    member = find_member(access.session, user_id)
    if member is None:
        raise ApiError(404, "member_not_found", "Member not found")
    if Permission.PUBLISH_REPLIES not in permissions_for(Role(role) for role in member.roles):
        raise ApiError(409, "not_a_publisher", "This person needs the publisher role first")
    poster = Poster(
        user_id=user_id,
        name=body.name,
        job_title=body.job_title,
        reddit_username=body.reddit_username,
        disclosure=checked_disclosure(access.session, body.disclosure),
        active=True,
    )
    if body.account:
        enter_account(access, poster, body.account)
    access.session.add(poster)
    save(access.session)
    record(access, Action.POSTER_ADDED, target(poster), PosterDetails(user_id=user_id))
    return commit_and_view(access, poster)


@router.patch("/{poster_id}")
def edit_poster(poster_id: uuid.UUID, body: PosterChanges, access: CanUsePosters) -> PosterView:
    """A different username clears the account's age and karma, unless new ones are sent."""
    poster = lock_poster(access, poster_id)
    changes = body.model_dump(exclude_unset=True, exclude={"account"})
    if "disclosure" in changes:
        changes["disclosure"] = checked_disclosure(access.session, changes["disclosure"])
    changed = [field for field, value in changes.items() if getattr(poster, field) != value]
    other_account = (
        body.reddit_username is not None
        and body.reddit_username.lower() != poster.reddit_username.lower()
    )
    for field in changed:
        setattr(poster, field, changes[field])
    if body.account:
        enter_account(access, poster, body.account)
        changed.append("account")
    elif other_account and poster.account_entered_on:
        poster.account_age_days = poster.account_karma = poster.account_entered_on = None
        changed.append("account")
    if changed:
        save(access.session)
        record(
            access,
            Action.POSTER_CHANGED,
            target(poster),
            PosterChanged(user_id=poster.user_id, fields=changed),
        )
    return commit_and_view(access, poster)


@router.post("/{poster_id}/deactivate")
def deactivate_poster(poster_id: uuid.UUID, access: CanUsePosters) -> PosterView:
    return set_active(access, poster_id, False, Action.POSTER_DEACTIVATED)


@router.post("/{poster_id}/activate")
def activate_poster(poster_id: uuid.UUID, access: CanManagePosters) -> PosterView:
    """Managers only, so a publisher cannot undo an admin's decision."""
    return set_active(access, poster_id, True, Action.POSTER_ACTIVATED)


def set_active(access: Access, poster_id: uuid.UUID, active: bool, action: Action) -> PosterView:
    poster = lock_poster(access, poster_id)
    if poster.active != active:
        poster.active = active
        record(access, action, target(poster), PosterDetails(user_id=poster.user_id))
    return commit_and_view(access, poster)


def is_manager(access: Access) -> bool:
    return Permission.MANAGE_TEAM in access.permissions


def target(poster: Poster) -> Target:
    return Target(TargetType.POSTER, poster.id)


def lock_poster(access: Access, poster_id: uuid.UUID) -> Poster:
    """Edits of one identity take turns, so each compares with the latest values."""
    query = select(Poster).where(Poster.id == poster_id).with_for_update()
    if not is_manager(access):
        query = query.where(Poster.user_id == access.user.id)
    poster = access.session.scalar(query)
    if poster is None:
        raise ApiError(404, "poster_not_found", "Posting identity not found")
    return poster


def enter_account(access: Access, poster: Poster, account: AccountFacts) -> None:
    if poster.user_id != access.user.id:
        raise ApiError(
            403, "own_account_only", "Only the person who posts can enter their age and karma"
        )
    poster.account_age_days = account.age_days
    poster.account_karma = account.karma
    entered = account.age_days is not None or account.karma is not None
    poster.account_entered_on = datetime.now(UTC).date() if entered else None


def checked_disclosure(session: Session, text: str) -> str:
    """Report a bad statement the same way as any other invalid input."""
    try:
        return check_disclosure(text, employer_name(session))
    except ValueError as error:
        problem = {
            "type": "value_error",
            "loc": ("body", "disclosure"),
            "msg": str(error),
            "input": text,
        }
        raise RequestValidationError([problem]) from None


def save(session: Session) -> None:
    """Let the database decide about duplicates, so two requests at once cannot both win."""
    try:
        session.flush()
    except IntegrityError as error:
        constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_posters_organization_id_reddit_username":
            raise ApiError(
                409, "username_taken", "This Reddit username is already used here"
            ) from None
        if constraint == "uq_posters_organization_id_user_id":
            raise ApiError(
                409, "already_has_identity", "This person already has a posting identity"
            ) from None
        raise


def commit_and_view(access: Access, poster: Poster) -> PosterView:
    session = access.session
    session.flush()
    session.refresh(poster)
    member = find_member(session, poster.user_id) if poster.user_id else None
    view = poster_view(poster, member.roles if member else None, employer_name(session))
    session.commit()
    return view
