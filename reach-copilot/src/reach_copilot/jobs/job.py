"""How to define a background job.

A job that touches an organization's data is always an organization job:

    @organization_job()
    def index_document(session: Session, document_id: str) -> None: ...

    index_document.send(broker, organization.id, str(document.id))

The session can only reach that organization, and is committed when the job returns.
Add each job to JOBS in worker.py. Arguments must be plain JSON values.

When people should be able to follow the work, make it a tracked job:

    @tracked_job()
    def read_website(session: Session, run: Run, product_id: str) -> None:
        run.report("reading_pages", done=3, total=20)
        ...
        run.result_id = profile.id

    job_run = read_website.start(broker, session, user.id, str(product.id))

Raise RunFailed to stop with a reason for the customer. jobs/runs.py states the guarantees.
"""

import uuid
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from typing import Any, Concatenate

import dramatiq
import structlog
from dramatiq import Broker, Message
from dramatiq.errors import BrokerError
from dramatiq.middleware import Retries
from redis.exceptions import RedisError
from sqlalchemy import Engine, func
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from reach_copilot.email import Mailer
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.once import ONCE_KEY
from reach_copilot.jobs.runs import (
    START_LIMIT,
    FailRuns,
    Run,
    RunFailed,
    RunOver,
    begin,
    change,
    failed,
    interrupted,
)
from reach_copilot.models import Organization
from reach_copilot.tenancy import organization_session

log = structlog.get_logger(__name__)

QUEUE = "default"
MAX_RETRIES = 5
TIME_LIMIT_SECONDS = 5 * 60


@dataclass(frozen=True)
class JobContext:
    """What a system job needs to read shared tables and send further jobs."""

    engine: Engine
    broker: Broker
    # Empty when this process cannot send email.
    mailer: Mailer | None = None


def organization_exists(engine: Engine, organization_id: uuid.UUID) -> bool:
    with organization_session(engine, organization_id) as session:
        return session.get(Organization, organization_id) is not None


@contextmanager
def ends_with_organization(engine: Engine, organization_id: uuid.UUID, job: str) -> Iterator[None]:
    """An organization can be deleted while a job works for it. The job is then simply over:
    its next write failed, and trying again would not help."""
    try:
        yield
    except SQLAlchemyError:
        if organization_exists(engine, organization_id):
            raise
        log.info("job_ended_with_organization", job=job, organization_id=str(organization_id))


class Job(ABC):
    def __init__(self, work: Callable[..., None], max_retries: int, time_limit_seconds: int):
        self.work = work
        self.name = work.__name__
        self.max_retries = max_retries
        self.time_limit_seconds = time_limit_seconds

    @abstractmethod
    def run(self, context: JobContext, *args: Any, **kwargs: Any) -> None:
        """Do the work, inside a worker."""

    def message(
        self, args: tuple[Any, ...], kwargs: dict[str, Any], once_key: str | None = None
    ) -> Message[None]:
        options = {} if once_key is None else {ONCE_KEY: once_key}
        return Message(
            queue_name=QUEUE, actor_name=self.name, args=args, kwargs=kwargs, options=options
        )


class OrganizationJob[**P](Job):
    """Works on one organization's data."""

    def run(self, context: JobContext, organization_id: str, *args: Any, **kwargs: Any) -> None:
        organization = uuid.UUID(organization_id)
        with (
            ends_with_organization(context.engine, organization, self.name),
            organization_session(context.engine, organization) as session,
        ):
            self.work(session, *args, **kwargs)
            session.commit()

    def send(
        self, broker: Broker, organization_id: uuid.UUID, *args: P.args, **kwargs: P.kwargs
    ) -> None:
        broker.enqueue(self.message((str(organization_id), *args), kwargs))

    def send_once(
        self,
        broker: Broker,
        organization_id: uuid.UUID,
        once_key: str,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> None:
        """Like send, but the work is not repeated for this key. See Once for the guarantee."""
        key = f"{organization_id}:{once_key}"
        broker.enqueue(self.message((str(organization_id), *args), kwargs, key))


class TrackedJob[**P](Job):
    """Works on one organization's data, and people can follow it as a JobRun."""

    def start(
        self,
        broker: Broker,
        session: Session,
        started_by: uuid.UUID | None,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> JobRun:
        """Commit the organization session, including a new run, and then send the job.

        If the queue cannot be reached, the run is returned as failed. If this process dies
        before sending, the run counts as failed after START_LIMIT.
        """
        job_run = JobRun(
            kind=self.name,
            started_by=started_by,
            deadline_at=func.clock_timestamp() + START_LIMIT,
        )
        session.add(job_run)
        session.commit()
        message = self.message((str(job_run.organization_id), str(job_run.id), *args), kwargs)
        try:
            broker.enqueue(message)
        except (RedisError, BrokerError):
            log.exception("job_not_sent", job=self.name)
            change(session, job_run.id, failed(interrupted()))
            session.commit()
        return job_run

    def run(
        self, context: JobContext, organization_id: str, run_id: str, *args: Any, **kwargs: Any
    ) -> None:
        organization = uuid.UUID(organization_id)
        run = begin(context.engine, organization, uuid.UUID(run_id), self.time_limit_seconds)
        if run is None:
            log.info("job_run_already_over", job=self.name, run_id=run_id)
            return
        with (
            ends_with_organization(context.engine, organization, self.name),
            organization_session(context.engine, organization) as session,
        ):
            # Roll back before changing the run elsewhere: this session may have it locked.
            try:
                self.work(session, run, *args, **kwargs)
                run.succeed(session)
                session.commit()
            except RunOver:
                session.rollback()
                log.warning("job_attempt_discarded", job=self.name, run_id=run_id)
            except RunFailed as reason:
                session.rollback()
                run.fail(reason)
                log.info("job_run_failed", job=self.name, run_id=run_id, code=reason.code)
            except BaseException:
                session.rollback()
                run.wait_for_retry()  # FailRuns ends it if there is no retry.
                raise


class SystemJob[**P](Job):
    """Belongs to no organization. Use it to find organizations and send each one a job."""

    def run(self, context: JobContext, *args: Any, **kwargs: Any) -> None:
        self.work(context, *args, **kwargs)

    def send(self, broker: Broker, *args: P.args, **kwargs: P.kwargs) -> None:
        broker.enqueue(self.message(args, kwargs))


def organization_job[**P](
    *, max_retries: int = MAX_RETRIES, time_limit_seconds: int = TIME_LIMIT_SECONDS
) -> Callable[[Callable[Concatenate[Session, P], None]], OrganizationJob[P]]:
    return lambda work: OrganizationJob(work, max_retries, time_limit_seconds)


def tracked_job[**P](
    *, max_retries: int = MAX_RETRIES, time_limit_seconds: int = TIME_LIMIT_SECONDS
) -> Callable[[Callable[Concatenate[Session, Run, P], None]], TrackedJob[P]]:
    return lambda work: TrackedJob(work, max_retries, time_limit_seconds)


def system_job[**P](
    *, max_retries: int = MAX_RETRIES, time_limit_seconds: int = TIME_LIMIT_SECONDS
) -> Callable[[Callable[Concatenate[JobContext, P], None]], SystemJob[P]]:
    return lambda work: SystemJob(work, max_retries, time_limit_seconds)


def declare_jobs(
    broker: Broker, engine: Engine, jobs: Iterable[Job], mailer: Mailer | None = None
) -> None:
    """Teach a worker's broker how to run these jobs. Sending does not need this."""
    jobs = list(jobs)
    tracked = {job.name for job in jobs if isinstance(job, TrackedJob)}
    broker.add_middleware(FailRuns(engine, tracked), before=Retries)
    context = JobContext(engine, broker, mailer)
    for job in jobs:
        declare = dramatiq.actor(
            broker=broker,
            actor_name=job.name,
            queue_name=QUEUE,
            max_retries=job.max_retries,
            time_limit=job.time_limit_seconds * 1000,
        )
        declare(partial(job.run, context))
