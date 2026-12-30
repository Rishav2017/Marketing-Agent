"""Remembering on which days a member used the app."""

import uuid
from datetime import UTC, date, datetime

import structlog
from sqlalchemy import Engine
from sqlalchemy.dialects.postgresql import insert

from reach_copilot.usage.connection import usage_session
from reach_copilot.usage.models import ActiveDay

log = structlog.get_logger(__name__)

MAX_REMEMBERED = 50_000
# What this process already saved, so that only a person's first request each day writes.
_saved: set[tuple[date, uuid.UUID, uuid.UUID]] = set()


def note_active(engine: Engine, organization_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Never fails the request."""
    today = datetime.now(UTC).date()
    key = (today, organization_id, user_id)
    if key in _saved:
        return
    row = {"id": uuid.uuid4(), "organization_id": organization_id, "user_id": user_id, "day": today}
    try:
        with usage_session(engine.url, organization_id) as session:
            # The table form, because only it can skip a day that is already there.
            session.execute(insert(ActiveDay.__table__).on_conflict_do_nothing(), row)  # type: ignore[arg-type]
            session.commit()
    except Exception as error:
        log.warning("active_day_not_saved", error=type(error).__name__)
    if len(_saved) >= MAX_REMEMBERED:
        _saved.clear()
    _saved.add(key)  # Also after a failure, so a struggling database is not asked each time.
