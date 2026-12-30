"""Account rules: passwords, and the links sent by email."""

import uuid
from collections.abc import Callable
from typing import Any

from fastapi import Request
from fastapi_users.exceptions import InvalidPasswordException, UserInactive, UserNotExists
from fastapi_users.manager import BaseUserManager, UUIDIDMixin
from fastapi_users.schemas import BaseUserCreate
from fastapi_users_db_sqlalchemy import SQLAlchemyUserDatabase
from sqlalchemy import Select, delete, select

from reach_copilot.email import EmailMessage
from reach_copilot.models import SessionToken, User
from reach_copilot.settings import Settings

MIN_PASSWORD_LENGTH = 12
MAX_PASSWORD_LENGTH = 128


class UserDatabase(SQLAlchemyUserDatabase[User, uuid.UUID]):
    """Leaves the commit to the caller, so related changes are saved together."""

    lock_rows = False

    async def get_by_email(self, email: str) -> User | None:
        # The library lower-cases the column, which would bypass its index.
        same_email = User.email == email.lower()
        return await self._get_user(select(User).where(same_email))  # type: ignore[arg-type]

    async def create(self, create_dict: dict[str, Any]) -> User:
        return await self._save(User(**create_dict))

    async def update(self, user: User, update_dict: dict[str, Any]) -> User:
        for name, value in update_dict.items():
            setattr(user, name, value)
        return await self._save(user)

    async def _save(self, user: User) -> User:
        self.session.add(user)
        await self.session.flush()
        await self.session.refresh(user)
        return user

    async def _get_user(self, statement: Select[Any]) -> User | None:
        if self.lock_rows:
            statement = statement.with_for_update()
        return await super()._get_user(statement)


class UserManager(UUIDIDMixin, BaseUserManager[User, uuid.UUID]):
    user_db: UserDatabase

    def __init__(
        self,
        user_db: UserDatabase,
        settings: Settings,
        send_email: Callable[[EmailMessage], None],
    ) -> None:
        super().__init__(user_db)
        self.reset_password_token_secret = settings.session_secret
        self.verification_token_secret = settings.session_secret
        self.web_url = str(settings.web_url).rstrip("/")
        self.send_email = send_email

    async def validate_password(self, password: str, user: BaseUserCreate | User) -> None:
        if len(password) < MIN_PASSWORD_LENGTH:
            raise InvalidPasswordException(
                f"Password must have at least {MIN_PASSWORD_LENGTH} characters"
            )
        if len(password) > MAX_PASSWORD_LENGTH:
            raise InvalidPasswordException(
                f"Password must have at most {MAX_PASSWORD_LENGTH} characters"
            )
        if password.lower() == user.email.lower():
            raise InvalidPasswordException("Password must not be your email address")

    async def send_reset_link(self, email: str) -> None:
        """Does similar work whether or not the account exists."""
        try:
            await self.forgot_password(await self.get_by_email(email))
        except (UserNotExists, UserInactive):
            self.password_helper.hash(email)

    async def reset_password(
        self, token: str, password: str, request: Request | None = None
    ) -> User:
        # Two uses of one link must take turns, so the second finds it already used.
        self.user_db.lock_rows = True
        return await super().reset_password(token, password, request)

    async def on_after_reset_password(self, user: User, request: Request | None = None) -> None:
        # The link came by email, so the address is proven too.
        await self.user_db.update(user, {"is_verified": True})
        await self.user_db.session.execute(
            delete(SessionToken).where(SessionToken.user_id == user.id)
        )

    # Tokens go after "#", which browsers never send to a server or in a Referer header.

    async def on_after_request_verify(
        self, user: User, token: str, request: Request | None = None
    ) -> None:
        self.send_email(
            EmailMessage(
                to=user.email,
                subject="Confirm your email for Reach Copilot",
                body=(
                    "Confirm your email address to finish signing up:\n"
                    f"{self.web_url}/verify-email#token={token}\n\n"
                    "The link works for one hour. If you did not sign up, ignore this email."
                ),
            )
        )

    async def on_after_forgot_password(
        self, user: User, token: str, request: Request | None = None
    ) -> None:
        self.send_email(
            EmailMessage(
                to=user.email,
                subject="Your Reach Copilot account",
                body=(
                    "Someone tried to sign up or asked for a new password with this email"
                    " address, which already has a Reach Copilot account.\n\n"
                    "Choose a new password:\n"
                    f"{self.web_url}/reset-password#token={token}\n\n"
                    f"Or sign in with your current password:\n{self.web_url}/sign-in\n\n"
                    "The password link works once, for one hour. If this was not you, ignore"
                    " this email. Your password has not changed."
                ),
            )
        )
