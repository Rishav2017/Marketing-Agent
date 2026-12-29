"""Login sessions, kept in the database so signing out really ends them."""

import hashlib
import secrets
import uuid

from fastapi_users.authentication import CookieTransport
from fastapi_users.authentication.strategy.db import DatabaseStrategy
from fastapi_users.manager import BaseUserManager

from reach_copilot.models import SessionToken, User
from reach_copilot.settings import Settings

SESSION_COOKIE = "reach_session"
SESSION_SECONDS = 7 * 24 * 60 * 60


def hash_token(token: str) -> str:
    # The token is long and random, so a fast hash is enough.
    return hashlib.sha256(token.encode()).hexdigest()


# The library's types do not know SQLAlchemy's Mapped columns.
class SessionStrategy(DatabaseStrategy[User, uuid.UUID, SessionToken]):  # type: ignore[type-var]
    """Only the browser holds the real token. The database holds its hash."""

    async def read_token(
        self, token: str | None, user_manager: BaseUserManager[User, uuid.UUID]
    ) -> User | None:
        return await super().read_token(hash_token(token) if token else None, user_manager)

    async def write_token(self, user: User) -> str:
        """Commits, together with any other changes waiting in the session."""
        token = secrets.token_urlsafe()
        await self.database.create({"token": hash_token(token), "user_id": user.id})
        return token

    async def destroy_token(self, token: str, user: User) -> None:
        await super().destroy_token(hash_token(token), user)


def session_cookie(settings: Settings) -> CookieTransport:
    return CookieTransport(
        cookie_name=SESSION_COOKIE,
        cookie_max_age=SESSION_SECONDS,
        cookie_secure=settings.environment == "production",
        cookie_httponly=True,
        cookie_samesite="lax",
    )
