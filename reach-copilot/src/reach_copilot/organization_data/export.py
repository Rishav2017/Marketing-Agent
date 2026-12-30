"""Making an export, reading it, and deleting it in time."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, Engine, and_, delete, select
from sqlalchemy.orm import Session

from reach_copilot.jobs.job import JobContext, system_job, tracked_job
from reach_copilot.jobs.models import UNFINISHED, JobRun
from reach_copilot.jobs.runs import CLOCK, Run
from reach_copilot.organization_data.archive import write_archive
from reach_copilot.organization_data.models import DataExport, DataExportPiece
from reach_copilot.tenancy import all_organizations_session, organization_session

KEEP_EXPORTS = timedelta(days=3)
TIME_LIMIT_SECONDS = 20 * 60


@tracked_job(max_retries=2, time_limit_seconds=TIME_LIMIT_SECONDS)
def export_organization(session: Session, run: Run) -> None:
    """Safe to repeat: each attempt makes its own export, and only a complete one is shown.

    Each piece is committed by itself. One long transaction would hold up deleting the
    organization until the export is done.
    """
    export = DataExport(expires_at=datetime.now(UTC) + KEEP_EXPORTS)
    session.add(export)
    session.commit()
    export_id, sizes = export.id, list[int]()

    def save(data: bytes) -> None:
        session.add(DataExportPiece(export_id=export_id, position=len(sizes), data=data))
        session.commit()
        sizes.append(len(data))

    with organization_session(run.engine, run.organization_id) as source:
        # All files then show the same moment, whatever people change meanwhile.
        source.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        write_archive(source, save, run.report)

    # Also removes what earlier attempts left behind.
    session.execute(delete(DataExport).where(DataExport.id != export_id))
    export.size_bytes = sum(sizes)
    run.result_id = export_id


@system_job()
def delete_old_exports(context: JobContext, period: str) -> None:
    with all_organizations_session(context.engine) as session:
        session.execute(delete(DataExport).where(DataExport.expires_at <= datetime.now(UTC)))
        session.commit()


def can_be_downloaded() -> ColumnElement[bool]:
    return and_(DataExport.size_bytes.is_not(None), DataExport.expires_at > datetime.now(UTC))


def newest_export(session: Session) -> DataExport | None:
    return session.scalar(
        select(DataExport)
        .where(can_be_downloaded())
        .order_by(DataExport.created_at.desc())
        .limit(1)
    )


def last_run(session: Session) -> JobRun | None:
    return session.scalar(
        select(JobRun)
        .where(JobRun.kind == export_organization.name)
        .order_by(JobRun.created_at.desc(), JobRun.id.desc())
        .limit(1)
    )


def running_export(session: Session) -> JobRun | None:
    """The export that is waiting or being made. A lost one no longer counts."""
    return session.scalar(
        select(JobRun)
        .where(
            JobRun.kind == export_organization.name,
            JobRun.status.in_(UNFINISHED),
            JobRun.deadline_at > CLOCK,
        )
        .limit(1)
    )


def read_pieces(
    engine: Engine, organization_id: uuid.UUID, export_id: uuid.UUID
) -> Iterator[bytes]:
    """Holds one piece in memory, and no connection while the browser is receiving it."""
    position = 0
    while True:
        with organization_session(engine, organization_id) as session:
            data = session.scalar(
                select(DataExportPiece.data).where(
                    DataExportPiece.export_id == export_id, DataExportPiece.position == position
                )
            )
        if data is None:
            return
        yield data
        position += 1
