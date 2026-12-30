"""Following background jobs: a list, one run, and one run as a live stream."""

import uuid
from datetime import datetime
from typing import Annotated, Self

from fastapi import Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.auth.dependencies import SessionTokenDep
from reach_copilot.errors import ApiError, ErrorResponse
from reach_copilot.jobs.models import JobRun, RunStatus
from reach_copilot.jobs.runs import fail_overdue
from reach_copilot.jobs.stream import StreamSlot, stream_events
from reach_copilot.organizations.access import (
    Access,
    allow,
    check_access_again,
    organization_router,
)
from reach_copilot.organizations.permissions import Permission
from reach_copilot.tenancy import organization_session

router = organization_router("/job-runs", tags=["job runs"])

ViewWork = Annotated[Access, allow(Permission.VIEW_WORK)]


class RunError(BaseModel):
    code: str
    message: str


class JobRunView(BaseModel):
    id: uuid.UUID
    kind: str
    status: RunStatus
    step: str | None
    done: int | None
    total: int | None
    error: RunError | None
    started_by: uuid.UUID | None
    result_id: uuid.UUID | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None

    @classmethod
    def of(cls, run: JobRun) -> Self:
        error = None
        if run.error_code and run.error_message:
            error = RunError(code=run.error_code, message=run.error_message)
        return cls(
            id=run.id,
            kind=run.kind,
            status=RunStatus(run.status),
            step=run.step,
            done=run.done,
            total=run.total,
            error=error,
            started_by=run.started_by,
            result_id=run.result_id,
            created_at=run.created_at,
            started_at=run.started_at,
            finished_at=run.finished_at,
        )


class JobRunList(BaseModel):
    items: list[JobRunView]
    total: int


def load_run(session: Session, run_id: uuid.UUID) -> JobRunView:
    fail_overdue(session, JobRun.id == run_id)
    run = session.scalar(select(JobRun).where(JobRun.id == run_id))
    if run is None:
        raise ApiError(404, "job_run_not_found", "This job was not found")
    return JobRunView.of(run)


@router.get("")
def list_job_runs(
    access: ViewWork,
    kind: Annotated[str | None, Query(max_length=100)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
) -> JobRunList:
    """Newest first."""
    fail_overdue(access.session)
    matching = () if kind is None else (JobRun.kind == kind,)
    newest = select(JobRun).where(*matching).order_by(JobRun.created_at.desc(), JobRun.id.desc())
    return JobRunList(
        items=[
            JobRunView.of(run) for run in access.session.scalars(newest.limit(limit).offset(offset))
        ],
        total=access.session.scalar(select(func.count(JobRun.id)).where(*matching)) or 0,
    )


@router.get("/{run_id}")
def get_job_run(run_id: uuid.UUID, access: ViewWork) -> JobRunView:
    return load_run(access.session, run_id)


@router.get(
    "/{run_id}/events",
    response_class=StreamingResponse,
    responses={
        200: {"description": "Server-sent events", "content": {"text/event-stream": {}}},
        429: {"model": ErrorResponse, "description": "Too many streams are open"},
    },
)
def follow_job_run(
    run_id: uuid.UUID, access: ViewWork, request: Request, token: SessionTokenDep
) -> StreamingResponse:
    """Server-sent events until the run finishes.

    A `run` event holds the whole run, as in the endpoint above. It is sent on connecting and
    after each change, so a reconnect misses nothing. A `ping` event shows that the
    connection still works. The server also ends the stream after a few minutes, or when the
    person signs out or loses access; browsers then reconnect and get the real answer.
    """
    state = request.app.state
    load_run(access.session, run_id)  # 404 before anything is streamed
    access.session.close()  # Gives its connection back. The stream opens its own when needed.

    slot = StreamSlot(state.redis, access.user.id)
    slot.take()

    def read() -> tuple[str, bool]:
        with organization_session(state.engine, access.organization_id) as session:
            run = load_run(session, run_id)
        return run.model_dump_json(), run.finished_at is not None

    async def check_access() -> None:
        await check_access_again(state, token, access.organization_id, Permission.VIEW_WORK)

    return StreamingResponse(
        stream_events(read, check_access, slot),
        media_type="text/event-stream",
        # Tells compressing proxies, Next.js included, and nginx to pass events on at once.
        headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"},
    )
