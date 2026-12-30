"""Refuses changes that another website asks a visitor's browser to make.

Plain ASGI around the whole app, so no endpoint can forget it.
"""

from urllib.parse import urlsplit

import structlog
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Receive, Scope, Send

from reach_copilot.auth.sessions import SESSION_COOKIE
from reach_copilot.errors import error_response
from reach_copilot.settings import Settings

log = structlog.get_logger(__name__)

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


class CsrfMiddleware:
    """Every request that can change something must come from our own pages.

    Browsers say where a request comes from, and a page cannot change what they say. This
    holds without a session cookie too: otherwise another site could sign a visitor in to an
    attacker's account. A request with no such header is not from a browser. It is let through
    unless it carries a session cookie, which only browsers should have.
    """

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        address = urlsplit(str(settings.web_url))
        self.web_origin = f"{address.scheme}://{address.netloc}"

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] in SAFE_METHODS
            or self.is_ours(Headers(scope=scope))
        ):
            await self.app(scope, receive, send)
            return
        log.warning("cross_site_request_refused")
        response = error_response(
            403, "cross_site_request", "This request did not come from the app. Reload the page."
        )
        await response(scope, receive, send)

    def is_ours(self, headers: Headers) -> bool:
        origins = headers.getlist("origin")
        if origins:
            return origins == [self.web_origin]
        site = headers.get("sec-fetch-site")
        if site is not None:
            return site == "same-origin"
        return not any(SESSION_COOKIE in cookies for cookies in headers.getlist("cookie"))
