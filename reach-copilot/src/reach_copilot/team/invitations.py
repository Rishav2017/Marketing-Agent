"""Inviting people by email, and accepting an invitation."""

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Request
from pydantic import BaseModel, EmailStr
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import (
    Action,
    InvitationAccepted,
    InvitationRevoked,
    MemberInvited,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record, record_as
from reach_copilot.auth.dependencies import SignedInUser
from reach_copilot.auth.router import Membership, SecretText, membership
from reach_copilot.auth.sessions import hash_token
from reach_copilot.email import EmailMessage, EmailSenderDep, deliver
from reach_copilot.errors import ApiError
from reach_copilot.models import Organization, OrganizationMember, Role, User
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.rate_limits import limit
from reach_copilot.team.members import PageSize, PageStart, members_with_email
from reach_copilot.team.models import Invitation
from reach_copilot.team.rules import (
    RoleList,
    check_owner_rule,
    find_member,
    lock_and_recheck,
    lock_team,
)
from reach_copilot.tenancy import all_organizations_session, organization_session
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.meters import Meter

INVITATION_LIFETIME = timedelta(days=7)

router = organization_router("/invitations", tags=["team"])
# For the invited person, who is not in the organization yet.
invited_router = APIRouter(prefix="/api/v1/invitations", tags=["team"])

ManageTeam = Annotated[Access, allow(Permission.MANAGE_TEAM)]


def inviter(access: ManageTeam) -> str:
    return str(access.user.id)


# Each invitation is an email to someone who may not want it.
invitation_limit = limit("invitations", 50, per=timedelta(hours=1), by=inviter, when_down="refuse")


class NewInvitation(BaseModel):
    email: EmailStr
    roles: RoleList


class InvitationView(BaseModel):
    id: uuid.UUID
    email: str
    roles: list[Role]
    created_at: datetime
    # An expired invitation stays listed, so it can be sent again or revoked.
    expires_at: datetime


class InvitationPage(BaseModel):
    items: list[InvitationView]
    total: int


class InvitationToken(BaseModel):
    """Sent in the body, because addresses end up in logs."""

    token: SecretText


class InvitationPreview(BaseModel):
    organization_name: str
    # The offered roles, or the current ones if the person is already a member.
    roles: list[Role]
    already_member: bool


def invitation_view(invitation: Invitation) -> InvitationView:
    return InvitationView.model_validate(invitation, from_attributes=True)


@router.get("")
def list_invitations(
    access: ManageTeam, limit: PageSize = 50, offset: PageStart = 0
) -> InvitationPage:
    is_open = Invitation.accepted_at.is_(None)
    invitations = access.session.scalars(
        select(Invitation).where(is_open).order_by(Invitation.email).limit(limit).offset(offset)
    )
    count = select(func.count()).select_from(Invitation).where(is_open)
    return InvitationPage(
        items=[invitation_view(invitation) for invitation in invitations],
        total=access.session.scalar(count) or 0,
    )


@router.post("", status_code=201, dependencies=[invitation_limit])
def invite(
    body: NewInvitation,
    access: ManageTeam,
    sender: EmailSenderDep,
    request: Request,
    background: BackgroundTasks,
) -> InvitationView:
    session = access.session
    email = body.email.lower()
    actor = lock_and_recheck(access, Permission.MANAGE_TEAM)
    check_owner_rule(actor, body.roles)
    if session.execute(members_with_email().filter_by(email=email)).first():
        raise ApiError(409, "already_member", "This person is already a member")
    # Old invitations to this address make room for the new one.
    session.execute(
        delete(Invitation).where(
            Invitation.email == email,
            or_(Invitation.accepted_at.is_not(None), Invitation.expires_at <= datetime.now(UTC)),
        )
    )
    if session.scalar(select(Invitation.id).where(Invitation.email == email)) is not None:
        raise ApiError(409, "already_invited", "This person already has an open invitation")
    check_limit(session, Meter.MEMBERS)

    invitation = Invitation(email=email, roles=list(body.roles))
    message = renew(invitation, access, request)
    session.add(invitation)
    session.flush()
    view = invitation_view(invitation)
    record_invited(access, view)
    session.commit()
    background.add_task(deliver, sender, message)
    return view


@router.post("/{invitation_id}/resend", dependencies=[invitation_limit])
def resend(
    invitation_id: uuid.UUID,
    access: ManageTeam,
    sender: EmailSenderDep,
    request: Request,
    background: BackgroundTasks,
) -> InvitationView:
    """Send a new link for another 7 days. The old link stops working."""
    invitation = lock_invitation(access, invitation_id)
    if invitation.expires_at <= datetime.now(UTC):  # It does not count until it is open again.
        check_limit(access.session, Meter.MEMBERS)
    message = renew(invitation, access, request)
    view = invitation_view(invitation)
    record_invited(access, view)
    access.session.commit()
    background.add_task(deliver, sender, message)
    return view


@router.delete("/{invitation_id}", status_code=204)
def revoke(invitation_id: uuid.UUID, access: ManageTeam) -> None:
    invitation = lock_invitation(access, invitation_id)
    view = invitation_view(invitation)
    access.session.delete(invitation)
    record(
        access,
        Action.INVITATION_REVOKED,
        Target(TargetType.INVITATION, view.id),
        InvitationRevoked(email=view.email, roles=view.roles),
    )
    access.session.commit()


def record_invited(access: Access, invitation: InvitationView) -> None:
    """Sending an invitation again counts too, because it then belongs to a new sender."""
    record(
        access,
        Action.MEMBER_INVITED,
        Target(TargetType.INVITATION, invitation.id),
        MemberInvited(email=invitation.email, roles=invitation.roles),
    )


def lock_invitation(access: Access, invitation_id: uuid.UUID) -> Invitation:
    """An open invitation that the signed-in member may change."""
    actor = lock_and_recheck(access, Permission.MANAGE_TEAM)
    invitation = access.session.scalar(
        select(Invitation).where(Invitation.id == invitation_id, Invitation.accepted_at.is_(None))
    )
    if invitation is None:
        raise ApiError(404, "invitation_not_found", "Invitation not found")
    check_owner_rule(actor, invitation.roles)
    return invitation


def renew(invitation: Invitation, access: Access, request: Request) -> EmailMessage:
    """Give the invitation a new link from this member, and write the email that carries it."""
    token = secrets.token_urlsafe()
    invitation.token_hash = hash_token(token)
    invitation.invited_by = access.user.id
    invitation.expires_at = datetime.now(UTC) + INVITATION_LIFETIME
    organization = access.session.get_one(Organization, access.organization_id)
    web_url = str(request.app.state.settings.web_url).rstrip("/")
    return EmailMessage(
        to=invitation.email,
        subject="You are invited to Reach Copilot",
        body=(
            f"{access.user.email} invited you to join this organization on Reach Copilot:\n"
            f"{organization.name}\n\n"
            # After "#", which browsers never send to a server or in a Referer header.
            f"See the invitation:\n{web_url}/invitation#token={token}\n\n"
            "Sign in with this email address first. If you have no account, sign up with this"
            " address, then open the link again.\n\n"
            "The link works for 7 days. If you do not know the sender, ignore this email."
        ),
    )


@invited_router.post("/preview")
def preview_invitation(
    body: InvitationToken, user: SignedInUser, request: Request
) -> InvitationPreview:
    """What the person would join. Changes nothing."""
    with open_organization_of(body.token, user, request) as session:
        invitation, member = find_usable(session, body.token, user)
        return InvitationPreview(
            organization_name=session.get_one(Organization, invitation.organization_id).name,
            roles=[Role(role) for role in (member or invitation).roles],
            already_member=member is not None,
        )


@invited_router.post("/accept")
def accept_invitation(body: InvitationToken, user: SignedInUser, request: Request) -> Membership:
    """Join. Safe to repeat: a member stays as they are, with the roles they have now."""
    with open_organization_of(body.token, user, request) as session:
        organization = lock_team(session, session.info["organization_id"])
        invitation, member = find_usable(session, body.token, user)
        assert organization is not None  # Its invitation still exists.
        if member is None:
            member = OrganizationMember(user_id=user.id, roles=list(invitation.roles))
            session.add(member)
            record_as(
                user,
                session,
                organization.id,
                Action.INVITATION_ACCEPTED,
                Target(TargetType.INVITATION, invitation.id),
                InvitationAccepted(roles=[Role(role) for role in invitation.roles]),
            )
        if invitation.accepted_at is None:
            invitation.accepted_at = datetime.now(UTC)
        joined = membership(
            organization.id, organization.name, [Role(role) for role in member.roles]
        )
        session.commit()
        return joined


def not_usable() -> ApiError:
    """One answer for every reason, so a stranger with the link learns nothing."""
    return ApiError(
        404,
        "invitation_not_found",
        "This invitation does not work any more, or it was sent to another email address",
    )


def open_organization_of(token: str, user: User, request: Request) -> Session:
    """A session for the inviting organization, only for the person who was invited."""
    engine = request.app.state.engine
    # The invited person cannot name the organization, so this one lookup spans all of them.
    with all_organizations_session(engine) as session:
        organization_id = session.scalar(
            select(Invitation.organization_id).where(
                Invitation.token_hash == hash_token(token), Invitation.email == user.email
            )
        )
    if organization_id is None:
        raise not_usable()
    return organization_session(engine, organization_id)


def find_usable(
    session: Session, token: str, user: User
) -> tuple[Invitation, OrganizationMember | None]:
    """The invitation, and the person's membership if they already joined."""
    invitation = session.scalar(
        select(Invitation).where(
            Invitation.token_hash == hash_token(token), Invitation.email == user.email
        )
    )
    if invitation is None:
        raise not_usable()
    member = find_member(session, user.id)
    is_open = invitation.accepted_at is None and invitation.expires_at > datetime.now(UTC)
    # An accepted link must not let a removed member back in.
    if member is None and not is_open:
        raise not_usable()
    return invitation, member
