"""Who may post as whom."""

import enum
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.models import Organization, OrganizationMember, Poster, Role
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission, permissions_for
from reach_copilot.policies.meaning import PublisherAccount
from reach_copilot.posters.disclosure import check_disclosure
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.profile.service import get_product


class Reason(enum.StrEnum):
    NOT_A_MEMBER = "not_a_member"
    NOT_A_PUBLISHER = "not_a_publisher"
    NO_IDENTITY = "no_identity"
    DEACTIVATED = "deactivated"
    DISCLOSURE_NEEDS_UPDATE = "disclosure_needs_update"


@dataclass(frozen=True)
class CannotPost:
    """Why someone may not post. The message can be shown to the user."""

    reason: Reason
    message: str


@dataclass(frozen=True)
class PostingIdentity:
    """Copy the name, username and disclosure into the record of each reply."""

    poster_id: UUID
    name: str
    reddit_username: str
    disclosure: str
    # Empty until the person enters their account's age or karma.
    account: PublisherAccount | None


NOT_A_MEMBER = CannotPost(Reason.NOT_A_MEMBER, "This person is no longer in the organization.")
NOT_A_PUBLISHER = CannotPost(Reason.NOT_A_PUBLISHER, "Posting needs the publisher role.")
NO_IDENTITY = CannotPost(Reason.NO_IDENTITY, "Add a posting identity first.")
DEACTIVATED = CannotPost(
    Reason.DEACTIVATED, "This identity is deactivated. An owner or admin can activate it."
)


def posting_identity(access: Access) -> PostingIdentity | CannotPost:
    """The identity the signed-in member may post as right now, or why there is none."""
    if Permission.PUBLISH_REPLIES not in access.permissions:
        return NOT_A_PUBLISHER
    poster = access.session.scalar(select(Poster).where(Poster.user_id == access.user.id))
    return identity_of(poster, access.permissions, employer_name(access.session))


def usable_identities(session: Session) -> dict[UUID, PostingIdentity]:
    """Everyone's identities that can be posted as right now, by poster id and in name order."""
    employer = employer_name(session)
    rows = session.execute(
        select(Poster, OrganizationMember.roles)
        .join(OrganizationMember, OrganizationMember.user_id == Poster.user_id)
        .where(Poster.active)
        .order_by(func.lower(Poster.name), Poster.id)
    )
    found = (
        identity_of(poster, permissions_for(Role(role) for role in roles), employer)
        for poster, roles in rows
    )
    return {one.poster_id: one for one in found if isinstance(one, PostingIdentity)}


def identity_of(
    poster: Poster | None, permissions: Iterable[Permission], employer: str
) -> PostingIdentity | CannotPost:
    if poster is None or poster.disclosure is None:
        return NO_IDENTITY
    problem = find_problem(poster, permissions, employer)
    if problem:
        return problem
    return PostingIdentity(
        poster_id=poster.id,
        name=poster.name,
        reddit_username=poster.reddit_username,
        disclosure=poster.disclosure,
        account=account_of(poster),
    )


def find_problem(
    poster: Poster, permissions: Iterable[Permission] | None, employer: str
) -> CannotPost | None:
    """Why nobody can post as this now. `permissions` are its person's, None if they left."""
    if permissions is None:
        return NOT_A_MEMBER
    if Permission.PUBLISH_REPLIES not in permissions:
        return NOT_A_PUBLISHER
    if not poster.active:
        return DEACTIVATED
    try:
        check_disclosure(poster.disclosure or "", employer)
    except ValueError as error:
        return CannotPost(
            Reason.DISCLOSURE_NEEDS_UPDATE, f"Update the disclosure statement. {error}"
        )
    return None


def account_of(poster: Poster) -> PublisherAccount | None:
    if poster.account_entered_on is None:
        return None
    return PublisherAccount(
        age_days=poster.account_age_days,
        karma=poster.account_karma,
        entered_on=poster.account_entered_on,
    )


def employer_name(session: Session) -> str:
    """The confirmed company name, or the organization's name until there is one."""
    product = get_product(session)
    company = ProductFacts.model_validate(product.facts).company_name if product else None
    return company.text if company else session.scalars(select(Organization.name)).one()
