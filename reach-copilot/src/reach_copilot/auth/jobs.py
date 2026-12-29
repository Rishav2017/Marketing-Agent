"""Background work for accounts."""

from datetime import UTC, datetime, timedelta

import structlog
from sqlalchemy import delete, select

from reach_copilot.auth.sessions import SESSION_SECONDS
from reach_copilot.jobs.job import JobContext, system_job
from reach_copilot.models import SessionToken
from reach_copilot.tenancy import all_organizations_session

log = structlog.get_logger(__name__)

BATCH_SIZE = 1000


@system_job()
def delete_expired_sessions(context: JobContext, period: str) -> None:
    """Expired sessions are refused already. This only stops them from piling up."""
    expired = SessionToken.created_at < datetime.now(UTC) - timedelta(seconds=SESSION_SECONDS)
    # Rows that a password reset is deleting right now are left to it.
    batch = select(SessionToken.token).where(expired).limit(BATCH_SIZE)
    batch = batch.with_for_update(skip_locked=True)
    total = 0
    while True:
        # Each batch is saved at once, so a retry goes on where this attempt stopped.
        with all_organizations_session(context.engine) as session:
            tokens = session.scalars(batch).all()
            session.execute(delete(SessionToken).where(SessionToken.token.in_(tokens)))
            session.commit()
        total += len(tokens)
        if len(tokens) < BATCH_SIZE:
            break
    log.info("expired_sessions_deleted", period=period, count=total)
