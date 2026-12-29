"""Sends unexpected errors to Sentry when REACH_SENTRY_DSN is set."""

from typing import Any

import sentry_sdk
from sentry_sdk.integrations.atexit import AtexitIntegration
from sentry_sdk.transport import Transport
from sentry_sdk.types import Event, Hint

from reach_copilot.settings import Settings

EVENT_KEYS = {"event_id", "timestamp", "level", "platform", "environment", "release", "sdk", "tags"}
FRAME_KEYS = {"filename", "function", "module", "lineno", "in_app", "context_line"}


def configure_monitoring(settings: Settings, transport: Transport | None = None) -> None:
    if not settings.sentry_dsn:
        return
    sentry_sdk.init(
        dsn=settings.sentry_dsn.get_secret_value(),
        environment=settings.environment,
        transport=transport,
        before_send=keep_safe_parts,
        # The default integrations collect requests, logs and queries. We report errors ourselves.
        default_integrations=False,
        auto_enabling_integrations=False,
        integrations=[AtexitIntegration()],
        auto_session_tracking=False,
        max_breadcrumbs=0,
        data_collection={
            "user_info": False,
            "http_bodies": [],
            "database_query_data": False,
            "queues": False,
            "stack_frame_variables": False,
        },
    )


def report_error(error: BaseException, **tags: str) -> None:
    """Does nothing when monitoring is off. Tags must not hold personal data."""
    with sentry_sdk.new_scope() as scope:
        scope.set_tags(tags)
        scope.capture_exception(error)


def keep_safe_parts(event: Event, _hint: Hint) -> Event:
    """Copy only what is known to be safe.

    Error messages are left out because they can quote customer data. The request ID tag
    leads to the full entry in our own logs.
    """
    source: dict[str, Any] = dict(event)
    safe = {key: value for key, value in source.items() if key in EVENT_KEYS}
    errors = source.get("exception", {}).get("values", [])
    safe["exception"] = {"values": [safe_error(error) for error in errors]}
    return safe  # type: ignore[return-value]


def safe_error(error: dict[str, Any]) -> dict[str, Any]:
    frames = (error.get("stacktrace") or {}).get("frames", [])
    return {
        "type": error.get("type"),
        "module": error.get("module"),
        "stacktrace": {
            "frames": [
                {key: value for key, value in frame.items() if key in FRAME_KEYS}
                for frame in frames
            ]
        },
    }
