"""The demo organization and one person for each role."""

import secrets

from fastapi_users.password import PasswordHelper
from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import Action, OrganizationCreated, Target, TargetType
from reach_copilot.audit.record import record_as
from reach_copilot.auth.users import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH
from reach_copilot.demo.base import ORGANIZATION_ID, DemoRefusedError, demo_id
from reach_copilot.models import Organization, OrganizationMember, Role, SessionToken, User
from reach_copilot.tenancy import all_organizations_session

NAME = "Example Co (demo data)"
WEBSITE = "https://example.com"
# Six people are more than the default plan allows.
PLAN = "growth"
# Never committed: the real one replaces it first.
NO_PASSWORD = "!"

# example.com is reserved, so nobody gets mail there.
EMAILS = {role: f"demo-{role}@example.com" for role in Role}


def add_team(engine: Engine, password: str | None) -> str | None:
    """Returns the password if it was set now, None if the accounts keep the one they have."""
    if password is not None and not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise DemoRefusedError(
            f"the password must have {MIN_PASSWORD_LENGTH} to {MAX_PASSWORD_LENGTH} characters."
        )
    # The one place that sees all organizations: this creates one. It only uses demo IDs.
    with all_organizations_session(engine) as session:
        if session.get(Organization, ORGANIZATION_ID) is None:
            password = password or secrets.token_urlsafe(16)
            add_organization(session)
        if password is not None:
            set_password(session, password)
        session.commit()
    return password


def add_organization(session: Session) -> None:
    session.add(Organization(id=ORGANIZATION_ID, name=NAME, website_url=WEBSITE, plan=PLAN))
    session.flush()
    for role, email in EMAILS.items():
        user = session.get(User, demo_id(role))
        if user is None:
            refuse_taken_address(session, email)
            user = User(
                id=demo_id(role), email=email, hashed_password=NO_PASSWORD, is_verified=True
            )
            session.add(user)
            session.flush()
        session.add(
            OrganizationMember(organization_id=ORGANIZATION_ID, user_id=user.id, roles=[role])
        )
        if role is Role.OWNER:
            record_as(
                user,
                session,
                ORGANIZATION_ID,
                Action.ORGANIZATION_CREATED,
                Target(TargetType.ORGANIZATION, ORGANIZATION_ID),
                OrganizationCreated(name=NAME),
            )


def refuse_taken_address(session: Session, email: str) -> None:
    same_email = User.email == email
    if session.scalar(select(User).where(same_email)):  # type: ignore[arg-type]
        raise DemoRefusedError(f"someone signed up as {email}. That account is left alone.")


def set_password(session: Session, password: str) -> None:
    helper = PasswordHelper()
    for role in EMAILS:
        user = session.get(User, demo_id(role))
        if user is None:
            continue
        is_new = user.hashed_password == NO_PASSWORD
        if not is_new and helper.verify_and_update(password, user.hashed_password)[0]:
            continue  # It has this password already.
        user.hashed_password = helper.hash(password)
        session.execute(delete(SessionToken).where(SessionToken.user_id == user.id))
