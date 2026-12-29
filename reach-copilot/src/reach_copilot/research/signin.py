"""Signing in to a research tool, the standard way for MCP servers (OAuth 2.1 with PKCE).

We register ourselves, send the person to the tool's own sign-in page, and get a token for a
one-time code when they return. We never see their password.
"""

import base64
import hashlib
import json
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode, urlsplit

from reach_copilot.providers.calls import RETRYABLE_STATUSES, ProviderError
from reach_copilot.research import web
from reach_copilot.research.access import PendingSignIn, ToolAccess
from reach_copilot.website.results import FetchError

SIGN_IN_LASTS = timedelta(minutes=15)
# Refreshed this long before it ends, so that it does not end during a scan's search.
EARLY = timedelta(minutes=2)
JSON = {"Accept": "application/json"}


class SignInFailed(ProviderError):
    """The tool's sign-in does not work with us, or was refused."""

    def __init__(self, reason: str) -> None:
        super().__init__(web.NAME, reason)


def begin(
    address: str, challenge: str, redirect_uri: str, user_id: uuid.UUID
) -> tuple[str, PendingSignIn]:
    """The page to send the person to, and what to keep until they return."""
    resource, service = find_service(address, challenge)
    client = register(service, redirect_uri)
    verifier = secrets.token_urlsafe(48)
    pending = PendingSignIn(
        user_id=user_id,
        state=secrets.token_urlsafe(32),
        verifier=verifier,
        redirect_uri=redirect_uri,
        token_endpoint=endpoint(service, "token_endpoint"),
        client_id=client["client_id"],
        client_secret=client.get("client_secret"),
        resource=resource,
        expires_at=datetime.now(UTC) + SIGN_IN_LASTS,
    )
    digest = hashlib.sha256(verifier.encode()).digest()
    query = {
        "response_type": "code",
        "client_id": pending.client_id,
        "redirect_uri": redirect_uri,
        "state": pending.state,
        "code_challenge": base64.urlsafe_b64encode(digest).decode().rstrip("="),
        "code_challenge_method": "S256",
        "resource": resource,
    }
    # Only what keeps us signed in. Never the person's name or email address.
    scopes = service.get("scopes_supported") or []
    if wanted := [scope for scope in ("openid", "offline_access") if scope in scopes]:
        query["scope"] = " ".join(wanted)
    page = endpoint(service, "authorization_endpoint")
    return f"{page}{'&' if '?' in page else '?'}{urlencode(query)}", pending


def finish(pending: PendingSignIn, code: str) -> ToolAccess:
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": pending.redirect_uri,
        "code_verifier": pending.verifier,
        "resource": pending.resource,
    }
    known = ToolAccess(
        token="",
        token_endpoint=pending.token_endpoint,
        client_id=pending.client_id,
        client_secret=pending.client_secret,
        resource=pending.resource,
    )
    return ask_token(known, form)


def is_ending(access: ToolAccess) -> bool:
    return access.expires_at is not None and access.expires_at - EARLY <= datetime.now(UTC)


def refresh(access: ToolAccess) -> ToolAccess:
    """A new token for an old one. Raises SignInFailed when a person has to sign in again."""
    if not (access.refresh_token and access.token_endpoint):
        raise SignInFailed("The sign-in has ended.")
    form = {"grant_type": "refresh_token", "refresh_token": access.refresh_token}
    if access.resource:
        form["resource"] = access.resource
    return ask_token(access, form)


def ask_token(known: ToolAccess, form: dict[str, str]) -> ToolAccess:
    form["client_id"] = known.client_id or ""
    if known.client_secret:
        form["client_secret"] = known.client_secret
    answer = web.exchange(
        "POST",
        known.token_endpoint or "",
        headers=JSON | {"Content-Type": "application/x-www-form-urlencoded"},
        body=urlencode(form).encode(),
    )
    if answer.status in RETRYABLE_STATUSES or answer.status >= 500:
        raise ProviderError(web.NAME, "Its sign-in service is not answering.", retryable=True)
    given = answer.json()
    token = given.get("access_token")
    if answer.status >= 400 or not isinstance(token, str) or not token.isascii():
        raise SignInFailed("The sign-in was not accepted.")
    lasts = given.get("expires_in")
    return known.model_copy(
        update={
            "token": token,
            "refresh_token": given.get("refresh_token") or known.refresh_token,
            "expires_at": datetime.now(UTC) + timedelta(seconds=lasts)
            if isinstance(lasts, (int, float))
            else None,
        }
    )


def find_service(address: str, challenge: str) -> tuple[str, dict[str, Any]]:
    """The address the token is for, and what the sign-in service says about itself."""
    parts = urlsplit(address)
    origin = f"{parts.scheme}://{parts.netloc}"
    named = re.search(r'resource_metadata="([^"]+)"', challenge)
    places = [f"{origin}/.well-known/oauth-protected-resource{parts.path.rstrip('/')}"]
    if named and urlsplit(named[1]).netloc == parts.netloc:
        places.insert(0, named[1])
    about = next((found for place in places if (found := read(place))), {})
    issuers = about.get("authorization_servers")
    issuer = issuers[0] if isinstance(issuers, list) and issuers else origin
    where = urlsplit(str(issuer))
    base, path = f"{where.scheme}://{where.netloc}", where.path.rstrip("/")
    for place in (
        f"{base}/.well-known/oauth-authorization-server{path}",
        f"{base}/.well-known/openid-configuration{path}",
        f"{base}{path}/.well-known/openid-configuration",
        f"{origin}/.well-known/oauth-authorization-server",
    ):
        service = read(place)
        if service.get("token_endpoint") and service.get("issuer") == issuer:
            return str(about.get("resource") or address), service
    raise SignInFailed("It asks for a sign-in, but does not say where. Try an access key.")


def read(place: str) -> dict[str, Any]:
    try:
        answer = web.exchange("GET", place, headers=JSON, timeout=8)
    except ProviderError:
        return {}
    return answer.json() if answer.status == 200 else {}


def register(service: dict[str, Any], redirect_uri: str) -> dict[str, str]:
    if not service.get("registration_endpoint"):
        raise SignInFailed("It does not let new apps sign in. Try an access key.")
    wanted = {
        "client_name": "Reach Copilot",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }
    answer = web.exchange(
        "POST",
        endpoint(service, "registration_endpoint"),
        headers=JSON | {"Content-Type": "application/json"},
        body=json.dumps(wanted).encode(),
    )
    client = answer.json()
    if answer.status not in (200, 201) or not isinstance(client.get("client_id"), str):
        raise SignInFailed("It did not let this app sign in. Try an access key.")
    return client


def endpoint(service: dict[str, Any], name: str) -> str:
    try:
        return str(web.check_address(str(service.get(name) or "")))
    except FetchError:
        raise SignInFailed("Its sign-in service gave an address we cannot use.") from None
