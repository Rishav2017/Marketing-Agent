"""Keys and sign-ins of research tools, encrypted so that a copy of the database is no use."""

import base64
import hashlib
import hmac
import uuid
from datetime import datetime

from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, Field, ValidationError

from reach_copilot.settings import Settings


class ToolAccess(BaseModel):
    """What we send to be let in. Without a refresh token it is simply a key."""

    token: str = Field(repr=False)
    expires_at: datetime | None = None
    refresh_token: str | None = Field(default=None, repr=False)
    token_endpoint: str | None = None
    client_id: str | None = None
    client_secret: str | None = Field(default=None, repr=False)
    resource: str | None = None


class PendingSignIn(BaseModel):
    """Kept between sending a person to the tool's sign-in page and their return."""

    user_id: uuid.UUID
    state: str = Field(repr=False)
    verifier: str = Field(repr=False)
    redirect_uri: str
    token_endpoint: str
    client_id: str
    client_secret: str | None = Field(default=None, repr=False)
    resource: str
    expires_at: datetime


def cipher(settings: Settings) -> Fernet:
    secret = settings.session_secret.get_secret_value().encode()
    key = hmac.digest(secret, b"reach-copilot research tools", hashlib.sha256)
    return Fernet(base64.urlsafe_b64encode(key))


def seal(settings: Settings, value: BaseModel) -> bytes:
    return cipher(settings).encrypt(value.model_dump_json().encode())


def open_sealed[T: BaseModel](settings: Settings, kind: type[T], sealed: bytes | None) -> T | None:
    """None if there is nothing, or the session secret changed since."""
    if sealed is None:
        return None
    try:
        return kind.model_validate_json(cipher(settings).decrypt(sealed))
    except (InvalidToken, ValidationError):
        return None
