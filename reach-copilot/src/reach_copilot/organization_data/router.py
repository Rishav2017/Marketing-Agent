"""Exporting an organization's data and deleting the organization. For owners only."""

import uuid
from datetime import datetime
from typing import Annotated

import structlog
from dramatiq.errors import BrokerError
from fastapi import BackgroundTasks, Request
from fastapi.responses import StreamingResponse
from fastapi_users.password import PasswordHelper
from pydantic import BaseModel, ConfigDict, Field
from redis.exceptions import RedisError
from sqlalchemy import select

from reach_copilot.audit.actions import Action, DataExportDetails, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.auth.router import SecretText
from reach_copilot.email import EmailSenderDep, deliver
from reach_copilot.errors import ApiError, ErrorResponse
from reach_copilot.jobs.router import JobRunView
from reach_copilot.jobs.runs import fail_overdue
from reach_copilot.organization_data.deletion import delete_with_everything, forget_organization
from reach_copilot.organization_data.export import (
    can_be_downloaded,
    export_organization,
    last_run,
    newest_export,
    read_pieces,
    running_export,
)
from reach_copilot.organization_data.models import DataExport
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.rate_limits import limit, minutes
from reach_copilot.team.rules import lock_and_recheck

router = organization_router("", tags=["organization data"])
log = structlog.get_logger(__name__)

CanExport = Annotated[Access, allow(Permission.EXPORT_ORGANIZATION)]
CanDelete = Annotated[Access, allow(Permission.DELETE_ORGANIZATION)]


def deleting_person(access: CanDelete) -> str:
    return str(access.user.id)


# Slows down guessing the password with someone else's open browser.
deletion_limit = limit(
    "organization-deletion", 10, per=minutes(15), by=deleting_person, when_down="refuse"
)


class ExportView(BaseModel):
    id: uuid.UUID
    created_at: datetime
    # A job deletes the file then.
    expires_at: datetime
    size_bytes: int


class ExportState(BaseModel):
    # The newest file that can be downloaded.
    export: ExportView | None
    # The newest attempt to make one, also if it is running or failed.
    run: JobRunView | None


class Deletion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The organization's name, typed again.
    name: Annotated[str, Field(max_length=1000)]
    password: Annotated[SecretText, Field(max_length=1000)]


@router.get("/data-export")
def get_export(access: CanExport) -> ExportState:
    fail_overdue(access.session)
    export, run = newest_export(access.session), last_run(access.session)
    return ExportState(
        export=ExportView.model_validate(export, from_attributes=True) if export else None,
        run=JobRunView.of(run) if run else None,
    )


@router.post(
    "/data-export",
    status_code=202,
    dependencies=[paid_limit("data-export", 5, Permission.EXPORT_ORGANIZATION)],
)
def start_export(access: CanExport, request: Request) -> JobRunView:
    """Start an export, or return the one being made. An earlier file stays until it is done."""
    lock_and_recheck(access, Permission.EXPORT_ORGANIZATION)  # simultaneous requests take turns
    if running := running_export(access.session):
        return JobRunView.of(running)
    record(
        access,
        Action.DATA_EXPORT_STARTED,
        Target(TargetType.ORGANIZATION, access.organization_id),
        DataExportDetails(),
    )
    return JobRunView.of(
        export_organization.start(request.app.state.broker, access.session, access.user.id)
    )


@router.get(
    "/data-export/{export_id}/file",
    response_class=StreamingResponse,
    responses={
        200: {"description": "A ZIP file", "content": {"application/zip": {}}},
        404: {"model": ErrorResponse, "description": "It expired or never existed"},
    },
    dependencies=[paid_limit("data-export-download", 30, Permission.EXPORT_ORGANIZATION)],
)
def download_export(export_id: uuid.UUID, access: CanExport, request: Request) -> StreamingResponse:
    session = access.session
    export = session.scalar(
        select(DataExport).where(DataExport.id == export_id, can_be_downloaded())
    )
    if export is None:
        raise ApiError(
            404, "export_not_found", "This export is no longer available. Make a new one."
        )
    size, day = export.size_bytes, export.created_at.date()
    record(
        access,
        Action.DATA_EXPORT_DOWNLOADED,
        Target(TargetType.ORGANIZATION, access.organization_id),
        DataExportDetails(),
    )
    session.commit()
    session.close()  # Gives its connection back. A download can take long.
    return StreamingResponse(
        read_pieces(request.app.state.engine, access.organization_id, export_id),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="reach-copilot-data-{day}.zip"',
            # Browsers then notice if the file breaks off, for example because it was deleted.
            "Content-Length": str(size),
            "Cache-Control": "no-store, no-transform",
        },
    )


@router.post("/deletion", status_code=204, dependencies=[deletion_limit])
def delete_organization(
    body: Deletion,
    access: CanDelete,
    sender: EmailSenderDep,
    request: Request,
    background: BackgroundTasks,
) -> None:
    """Delete the organization and all of its data, at once and for good."""
    correct, _ = PasswordHelper().verify_and_update(body.password, access.user.hashed_password)
    if not correct:
        # Not 401, which means that nobody is signed in.
        raise ApiError(403, "wrong_password", "This password is wrong")
    for message in delete_with_everything(access, body.name.strip()):
        background.add_task(deliver, sender, message)
    try:
        forget_organization.send(request.app.state.broker, str(access.organization_id))
    except (RedisError, BrokerError):
        # The organization is gone. What is left in Redis expires by itself.
        log.exception("job_not_sent", job=forget_organization.name)
