"""What endpoints need to work with accounts. Other areas should use SignedInUser."""

from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import BackgroundTasks, Depends, Request
from fastapi.security import APIKeyCookie
from fastapi_users_db_sqlalchemy.access_token import SQLAlchemyAccessTokenDatabase
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import State

from reach_copilot.auth.sessions import SESSION_COOKIE, SESSION_SECONDS, SessionStrategy
from reach_copilot.auth.users import UserDatabase, UserManager
from reach_copilot.email import EmailMessage, deliver, get_email_sender
from reach_copilot.errors import ApiError
from reach_copilot.models import SessionToken, User
from reach_copilot.tenancy import ALL_ORGANIZATIONS


def account_session(state: State) -> AsyncSession:
    """Sees every organization, because signing in happens before one is chosen."""
    return AsyncSession(state.async_engine, info={ALL_ORGANIZATIONS: True}, expire_on_commit=False)


async def get_account_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with account_session(request.app.state) as session:
        yield session


AccountSessionDep = Annotated[AsyncSession, Depends(get_account_session)]


def get_user_manager(
    request: Request, session: AccountSessionDep, background: BackgroundTasks
) -> UserManager:
    def send_after_response(message: EmailMessage) -> None:
        background.add_task(deliver, get_email_sender(request), message)

    return UserManager(UserDatabase(session, User), request.app.state.settings, send_after_response)


def get_session_strategy(session: AccountSessionDep) -> SessionStrategy:
    # Any, because mypy judges our model against the library's protocol differently on each run.
    tokens = SQLAlchemyAccessTokenDatabase[Any](session, SessionToken)
    return SessionStrategy(tokens, SESSION_SECONDS)


UserManagerDep = Annotated[UserManager, Depends(get_user_manager)]
SessionStrategyDep = Annotated[SessionStrategy, Depends(get_session_strategy)]
SessionTokenDep = Annotated[
    str | None, Depends(APIKeyCookie(name=SESSION_COOKIE, auto_error=False))
]


async def get_signed_in_user(
    token: SessionTokenDep,
    session: AccountSessionDep,
    strategy: SessionStrategyDep,
    manager: UserManagerDep,
) -> User:
    user = await strategy.read_token(token, manager)
    # Give the connection back now, so a long request does not hold it.
    await session.commit()
    if user is None or not user.is_active or not user.is_verified:
        raise ApiError(401, "sign_in_required", "Sign in first")
    return user


async def check_signed_in_again(state: State, token: str | None) -> User:
    """For a response that stays open long after its request was checked."""
    async with account_session(state) as session:
        users = UserManager(UserDatabase(session, User), state.settings, send_email=lambda _: None)
        return await get_signed_in_user(token, session, get_session_strategy(session), users)


SignedInUser = Annotated[User, Depends(get_signed_in_user)]
