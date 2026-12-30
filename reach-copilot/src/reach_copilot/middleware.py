"""Request IDs, the request log line, unexpected errors and security headers.

Plain ASGI, so streamed responses pass through untouched.
"""

import re
import time
import uuid

import structlog
from fastapi import FastAPI
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from reach_copilot.errors import internal_error_response
from reach_copilot.monitoring import report_error
from reach_copilot.settings import Settings

log = structlog.get_logger(__name__)

SAFE_REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")

API_POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
# FastAPI's docs pages load their scripts and styles from these addresses.
DOCS_POLICY = (
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; "
    "connect-src 'self'; worker-src blob:; "
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net; "
    "style-src 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; "
    "font-src https://fonts.gstatic.com; "
    "img-src 'self' data: https://fastapi.tiangolo.com https://cdn.redoc.ly"
)


def add_request_middleware(app: FastAPI, settings: Settings) -> None:
    """Call this after adding any other middleware, so that these wrap all of it."""
    production = settings.environment == "production"
    docs_paths = {app.docs_url, app.redoc_url, app.swagger_ui_oauth2_redirect_url}
    app.add_middleware(RequestMiddleware)
    app.add_middleware(
        SecurityHeadersMiddleware,
        production=production,
        docs_paths=set() if production else docs_paths,
    )


class RequestMiddleware:
    """Gives each request an ID, logs it once and turns a crash into a safe response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = choose_request_id(Headers(scope=scope).get("x-request-id"))
        started = time.perf_counter()
        status: int | None = None

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                message.setdefault("headers", [])
                MutableHeaders(scope=message)["X-Request-ID"] = request_id
            await send(message)

        with structlog.contextvars.bound_contextvars(request_id=request_id):
            try:
                await self.app(scope, receive, send_with_id)
            except Exception as error:
                log.exception("unexpected_error")
                report_error(error, request_id=request_id)
                if status is not None:
                    raise  # Too late for an error response: the server must cut the connection.
                await internal_error_response()(scope, receive, send_with_id)
            finally:
                log.info(
                    "request",
                    method=scope["method"],
                    route=route_template(scope),
                    status=status,
                    duration_ms=round((time.perf_counter() - started) * 1000, 1),
                )


def choose_request_id(incoming: str | None) -> str:
    if incoming and SAFE_REQUEST_ID.fullmatch(incoming):
        return incoming
    return uuid.uuid4().hex


def route_template(scope: Scope) -> str | None:
    """Such as /api/v1/threads/{id}. Real paths are not logged: they can hold tokens."""
    # For routes from an included router, only this FastAPI entry knows the full template.
    route = scope.get("fastapi", {}).get("effective_route_context") or scope.get("route")
    return getattr(route, "path", None)


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp, production: bool, docs_paths: set[str | None]) -> None:
        self.app = app
        self.docs_paths = docs_paths
        self.headers = {
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
        }
        if production:
            self.headers["Strict-Transport-Security"] = "max-age=31536000"

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope["path"]

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                headers = MutableHeaders(scope=message)
                headers.update(self.headers)
                headers["Content-Security-Policy"] = (
                    DOCS_POLICY if path in self.docs_paths else API_POLICY
                )
                if path == "/api" or path.startswith("/api/"):
                    # Streams also say "no-transform", so that proxies do not hold them back.
                    if "no-store" not in headers.get("Cache-Control", ""):
                        headers["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_with_headers)
