"""How a job run moves from queued to finished. Jobs use it through `tracked_job` in job.py.

The guarantees:

- A job is sent only after its run is committed, so a rolled back run sends nothing.
- "succeeded" is saved in the same transaction as the job's work: both happen or neither.
- A finished run never changes, and its job does not run again.
- Only the newest attempt can save its work. An older one that turns out to be alive is
  rolled back.
- No run stays unfinished for ever. Each has a deadline that moves with every attempt.
  If the message was lost, or a worker died and nobody took over, the run counts as failed
  once the deadline passes. The work is then not done: the person has to start it again.
"""

import re
import uuid
from datetime import timedelta
from typing import Any

from dramatiq import Broker, MessageProxy, Middleware
from dramatiq.middleware import TimeLimitExceeded
from sqlalchemy import ColumnElement, Engine, func, update
from sqlalchemy.orm import Session

from reach_copilot.jobs.models import UNFINISHED, JobRun, RunStatus
from reach_copilot.tenancy import organization_session

# How long a message may wait in the queue.
START_LIMIT = timedelta(minutes=30)
# Dramatiq waits at most 10 minutes before a retry, which then waits in the queue too.
RETRY_LIMIT = timedelta(minutes=10) + START_LIMIT
# On top of the job's time limit. Long enough for another worker to take over.
TAKEOVER_MARGIN = timedelta(minutes=3)

CODE = re.compile(r"[a-z][a-z0-9_]{0,49}")
MAX_MESSAGE_LENGTH = 300

# Not now(), which stands still during a transaction.
CLOCK = func.clock_timestamp()


class RunFailed(Exception):
    """Raise in a tracked job to stop for good, with a reason the customer will see.

    Use a fixed sentence. Never include customer text, web content or another error's text.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(code)
        if len(message) > MAX_MESSAGE_LENGTH:
            raise ValueError("The message is too long")
        self.code = require_code(code)
        self.message = message


class RunOver(Exception):
    """This attempt no longer counts: the run finished, or a newer attempt took over."""


def interrupted() -> RunFailed:
    return RunFailed("interrupted", "This stopped before it finished. Please try again.")


def require_code(value: str) -> str:
    """Codes only, so that no customer text ends up in a run."""
    if not CODE.fullmatch(value):
        raise ValueError("Use a short code such as reading_pages")
    return value


class Run:
    """The current attempt. A tracked job uses it to report on its work."""

    def __init__(
        self, engine: Engine, organization_id: uuid.UUID, run_id: uuid.UUID, attempt: int
    ) -> None:
        self.engine = engine
        self.organization_id = organization_id
        self.id = run_id
        # Set this to point at what the job made.
        self.result_id: uuid.UUID | None = None
        self._still_ours = (JobRun.status == RunStatus.RUNNING, JobRun.attempts == attempt)

    def report(self, step: str, done: int | None = None, total: int | None = None) -> None:
        """Show progress at once, while the job's own transaction stays open."""
        values = {"step": require_code(step), "done": done, "total": total}
        if not self._change_now(values):
            raise RunOver

    def succeed(self, session: Session) -> None:
        """Part of the job's own transaction, which the caller commits."""
        values = finished(RunStatus.SUCCEEDED) | {"result_id": self.result_id}
        if not change(session, self.id, values, *self._still_ours):
            raise RunOver

    def fail(self, reason: RunFailed) -> None:
        self._change_now(failed(reason))

    def wait_for_retry(self) -> None:
        self._change_now({"status": RunStatus.QUEUED, "deadline_at": CLOCK + RETRY_LIMIT})

    def _change_now(self, values: dict[str, Any]) -> bool:
        with organization_session(self.engine, self.organization_id) as session:
            changed = change(session, self.id, values, *self._still_ours)
            session.commit()
            return changed


def change(
    session: Session, run_id: uuid.UUID, values: dict[str, Any], *only_if: ColumnElement[bool]
) -> bool:
    """Change the run if the conditions still hold. Says whether it did."""
    changed = session.scalar(
        update(JobRun)
        .where(JobRun.id == run_id, *only_if)
        .values(updated_at=CLOCK, **values)
        .returning(JobRun.id)
        .execution_options(synchronize_session=False)
    )
    return changed is not None


def finished(status: RunStatus) -> dict[str, Any]:
    return {"status": status, "finished_at": CLOCK}


def failed(reason: RunFailed) -> dict[str, Any]:
    return finished(RunStatus.FAILED) | {
        "error_code": reason.code,
        "error_message": reason.message,
    }


def begin(
    engine: Engine, organization_id: uuid.UUID, run_id: uuid.UUID, time_limit_seconds: int
) -> Run | None:
    """Start an attempt, or return None if the run is already over."""
    time_limit = timedelta(seconds=time_limit_seconds)
    with organization_session(engine, organization_id) as session:
        attempt = session.scalar(
            update(JobRun)
            .where(JobRun.id == run_id, JobRun.status.in_(UNFINISHED), JobRun.deadline_at > CLOCK)
            .values(
                status=RunStatus.RUNNING,
                attempts=JobRun.attempts + 1,
                step=None,
                done=None,
                total=None,
                started_at=func.coalesce(JobRun.started_at, CLOCK),
                deadline_at=CLOCK + time_limit + TAKEOVER_MARGIN,
                updated_at=CLOCK,
            )
            .returning(JobRun.attempts)
            .execution_options(synchronize_session=False)
        )
        session.commit()
    return None if attempt is None else Run(engine, organization_id, run_id, attempt)


def fail_overdue(session: Session, *only_if: ColumnElement[bool]) -> None:
    """Close this organization's lost runs. Call before showing runs to anyone."""
    session.execute(
        update(JobRun)
        .where(JobRun.status.in_(UNFINISHED), JobRun.deadline_at <= CLOCK, *only_if)
        .values(updated_at=CLOCK, **failed(interrupted()))
        .execution_options(synchronize_session=False)
    )
    session.commit()


class FailRuns(Middleware):
    """Marks a run failed when its job is out of retries. Must see an attempt after Retries."""

    def __init__(self, engine: Engine, job_names: set[str]) -> None:
        self.engine = engine
        self.job_names = job_names

    def after_process_message(
        self,
        broker: Broker,
        message: MessageProxy,
        *,
        result: Any = None,
        exception: BaseException | None = None,
    ) -> None:
        if exception is None or not message.failed or message.actor_name not in self.job_names:
            return
        if isinstance(exception, TimeLimitExceeded):
            reason = RunFailed("took_too_long", "This took too long and was stopped.")
        else:
            reason = RunFailed("internal_error", "Something went wrong. Please try again.")
        organization_id, run_id = (uuid.UUID(value) for value in message.args[:2])
        with organization_session(self.engine, organization_id) as session:
            # The attempt put it back to queued. If it is running, a newer attempt has it.
            change(session, run_id, failed(reason), JobRun.status == RunStatus.QUEUED)
            session.commit()
