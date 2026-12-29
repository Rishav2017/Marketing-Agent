"""Account endpoints.

Responses never say whether an email address has an account.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.security import OAuth2PasswordRequestForm
from fastapi_users.exceptions import (
    InvalidPasswordException,
    InvalidResetPasswordToken,
    InvalidVerifyToken,
    UserAlreadyExists,
    UserAlreadyVerified,
    UserInactive,
    UserNotExists,
)
from fastapi_users.schemas import BaseUserCreate
from pydantic import AfterValidator, BaseModel, EmailStr, StringConstraints
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.actions import Action, OrganizationCreated, Target, TargetType
from reach_copilot.audit.record import record_as
from reach_copilot.auth.dependencies import (
    AccountSessionDep,
    SessionStrategyDep,
    SessionTokenDep,
    SignedInUser,
    UserManagerDep,
)
from reach_copilot.auth.limits import (
    limit_emails,
    limit_sign_in,
    link_limit,
    remember_device,
)
from reach_copilot.auth.sessions import SessionStrategy, session_cookie
from reach_copilot.email import get_email_sender
from reach_copilot.errors import ApiError
from reach_copilot.models import Organization, OrganizationMember, Role, User
from reach_copilot.organizations.permissions import Permission, permissions_for

router = APIRouter(prefix="/api/v1/auth", tags=["accounts"])

CHECK_EMAIL = "Check your email to continue"
SIGN_IN_FAILED = "Email or password is wrong, or the email address is not confirmed yet"
VERIFY_FAILED = "This link does not work any more, or the password is wrong"
RESET_FAILED = "This link does not work any more. Ask for a new one"

# Without a working sender these endpoints stop before changing anything.
needs_email = [Depends(get_email_sender)]


def replace_broken_characters(text: str) -> str:
    """JSON can carry half characters, which would crash the password hasher."""
    return text.encode(errors="replace").decode()


SecretText = Annotated[str, AfterValidator(replace_broken_characters)]


class EmailRequest(BaseModel):
    email: EmailStr


class Credentials(EmailRequest):
    password: SecretText


class SignUp(Credentials):
    # Left out by someone who only wants to join an organization they are invited to.
    organization_name: (
        Annotated[
            str,
            StringConstraints(
                strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00-\x1f\x7f]+$"
            ),
        ]
        | None
    ) = None


class LinkWithPassword(BaseModel):
    token: SecretText
    password: SecretText


class Accepted(BaseModel):
    message: str = CHECK_EMAIL


class Membership(BaseModel):
    id: uuid.UUID
    name: str
    roles: list[Role]
    # What those roles allow, so that screens never decide it themselves.
    permissions: list[Permission]


class CurrentUser(BaseModel):
    id: uuid.UUID
    email: str
    organizations: list[Membership]


@router.post("/sign-up", status_code=202, dependencies=needs_email)
async def sign_up(
    body: SignUp, request: Request, session: AccountSessionDep, manager: UserManagerDep
) -> Accepted:
    """Create a user, and their organization if they named one, all or nothing."""
    await limit_emails(request, body.email, "sign-up")
    try:
        user = await manager.create(
            BaseUserCreate(email=body.email, password=body.password), safe=True
        )
    except InvalidPasswordException as error:
        raise ApiError(422, "weak_password", error.reason) from error
    except (UserAlreadyExists, IntegrityError):  # IntegrityError: a simultaneous sign-up won
        await session.rollback()
        await manager.send_reset_link(body.email)
        return Accepted()

    if body.organization_name is not None:
        organization = Organization(name=body.organization_name)
        session.add(organization)
        await session.flush()
        session.add(
            OrganizationMember(organization_id=organization.id, user_id=user.id, roles=[Role.OWNER])
        )
        record_as(
            user,
            session,
            organization.id,
            Action.ORGANIZATION_CREATED,
            Target(TargetType.ORGANIZATION, organization.id),
            OrganizationCreated(name=organization.name),
        )
    await session.commit()
    await manager.request_verify(user)
    return Accepted()


@router.post("/verify-email/request", status_code=202, dependencies=needs_email)
async def request_verification(
    body: EmailRequest, request: Request, manager: UserManagerDep
) -> Accepted:
    await limit_emails(request, body.email, "verify")
    try:
        await manager.request_verify(await manager.get_by_email(body.email))
    except (UserNotExists, UserInactive, UserAlreadyVerified):
        pass
    return Accepted()


@router.post("/verify-email", status_code=204, response_class=Response, dependencies=[link_limit])
async def verify_email(
    body: LinkWithPassword, request: Request, manager: UserManagerDep, strategy: SessionStrategyDep
) -> Response:
    """Confirm the address and sign in.

    Needs the password too. Otherwise someone could sign up with another person's address
    and own a confirmed account as soon as that person clicked the link.
    """
    try:
        user = await manager.verify(body.token)
    except (InvalidVerifyToken, UserAlreadyVerified) as error:
        raise ApiError(400, "invalid_link_or_password", VERIFY_FAILED) from error
    # Nothing is saved until the session below is written.
    correct, _ = manager.password_helper.verify_and_update(body.password, user.hashed_password)
    if not correct or not user.is_active:
        raise ApiError(400, "invalid_link_or_password", VERIFY_FAILED)
    return await start_session(user, request, strategy)


@router.post("/sign-in", status_code=204, response_class=Response)
async def sign_in(
    body: Credentials,
    request: Request,
    session: AccountSessionDep,
    manager: UserManagerDep,
    strategy: SessionStrategyDep,
) -> Response:
    await limit_sign_in(request, body.email)
    user = await manager.authenticate(
        OAuth2PasswordRequestForm(username=body.email, password=body.password)
    )
    if user is None or not user.is_active or not user.is_verified:
        raise ApiError(401, "sign_in_failed", SIGN_IN_FAILED)
    # A password reset may have finished meanwhile. The old password must not start a session.
    checked_password = user.hashed_password
    await session.refresh(user, with_for_update=True)
    if user.hashed_password != checked_password:
        raise ApiError(401, "sign_in_failed", SIGN_IN_FAILED)
    return await start_session(user, request, strategy)


@router.post("/sign-out", status_code=204, response_class=Response)
async def sign_out(
    request: Request, token: SessionTokenDep, manager: UserManagerDep, strategy: SessionStrategyDep
) -> Response:
    """Works without a valid session too, so the cookie is always cleared."""
    user = await strategy.read_token(token, manager)
    if token and user:
        await strategy.destroy_token(token, user)
    return await session_cookie(request.app.state.settings).get_logout_response()


@router.post("/reset-password/request", status_code=202, dependencies=needs_email)
async def request_password_reset(
    body: EmailRequest, request: Request, manager: UserManagerDep
) -> Accepted:
    await limit_emails(request, body.email, "reset")
    await manager.send_reset_link(body.email)
    return Accepted()


@router.post("/reset-password", status_code=204, response_class=Response, dependencies=[link_limit])
async def reset_password(
    body: LinkWithPassword, request: Request, session: AccountSessionDep, manager: UserManagerDep
) -> Response:
    """Set a new password, confirm the address and end all of the user's sessions."""
    try:
        user = await manager.reset_password(body.token, body.password)
    except InvalidPasswordException as error:
        raise ApiError(422, "weak_password", error.reason) from error
    except (InvalidResetPasswordToken, UserNotExists, UserInactive) as error:
        raise ApiError(400, "invalid_link", RESET_FAILED) from error
    await session.commit()
    response = Response(status_code=204)
    remember_device(response, request.app.state.settings, user.email)
    return response


def membership(id: uuid.UUID, name: str, roles: list[Role]) -> Membership:
    return Membership(id=id, name=name, roles=roles, permissions=sorted(permissions_for(roles)))


@router.get("/me")
async def current_user(user: SignedInUser, session: AccountSessionDep) -> CurrentUser:
    memberships = await session.execute(
        select(Organization.id, Organization.name, OrganizationMember.roles)
        .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
        .where(OrganizationMember.user_id == user.id)
        .order_by(Organization.name, Organization.id)
    )
    return CurrentUser(
        id=user.id,
        email=user.email,
        organizations=[
            membership(id, name, [Role(role) for role in roles]) for id, name, roles in memberships
        ],
    )


async def start_session(user: User, request: Request, strategy: SessionStrategy) -> Response:
    token = await strategy.write_token(user)
    settings = request.app.state.settings
    response = await session_cookie(settings).get_login_response(token)
    remember_device(response, settings, user.email)
    return response
