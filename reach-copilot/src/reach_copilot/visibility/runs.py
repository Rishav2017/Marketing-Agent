"""Asking the engines. Each organization has one run a week.

A run has one row for each engine and question, made before anything is asked. Starting a run
again in the same week only fills its gaps, so repeats never add a second answer.
"""

import uuid
from collections.abc import Iterable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import structlog
from sqlalchemy import Engine, Select, func, select, update
from sqlalchemy.orm import Session

from reach_copilot.jobs.job import JobContext, organization_job, system_job
from reach_copilot.monitoring import report_error
from reach_copilot.notifications.kinds import Kind, VisibilityEngineFailed, VisibilityReportReady
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.service import lock_profile
from reach_copilot.providers.ai_engines import AIEngine, EngineAnswer, EngineName
from reach_copilot.providers.build import FakeInProductionError, build_ai_engines, build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.llm import LLM
from reach_copilot.settings import Settings
from reach_copilot.tenancy import ORGANIZATION, all_organizations_session, organization_session
from reach_copilot.usage.limits import LimitReached, check_limit
from reach_copilot.usage.metered import metered_engines, metered_llm
from reach_copilot.usage.meters import Meter
from reach_copilot.visibility.citations import read_source, read_sources
from reach_copilot.visibility.mentions import Mention, find_mentions
from reach_copilot.visibility.models import (
    BuyerQuestion,
    Citation,
    ResultStatus,
    Sentiment,
    VisibilityResult,
    VisibilityRun,
)
from reach_copilot.visibility.names import Tracked, tracked_names
from reach_copilot.visibility.sentiment import judge_sentiment

log = structlog.get_logger(__name__)

CALLS_AT_ONCE = 6
# 150 slow answers take a while. A run that is cut off continues where it stopped.
TIME_LIMIT_SECONDS = 30 * 60
MAX_ANSWER_LENGTH = 50_000


@dataclass(frozen=True)
class CheckedAnswer:
    answer: EngineAnswer
    # The text as it is kept. Names are looked for in it, so people can check every mention.
    text: str
    brand: Mention
    competitors: list[Mention]
    sentiment: Sentiment | None


def week_of(now: datetime) -> str:
    """The same name as the scheduler's weekly period, which starts on Monday in UTC."""
    return now.astimezone(UTC).strftime("%G-W%V")


def engines_in_use(settings: Settings) -> list[AIEngine]:
    """None at all when production was never told which engines to use."""
    try:
        return build_ai_engines(settings)
    except FakeInProductionError as error:
        log.error("visibility_engines_not_set_up", reason=str(error))
        return []


def llm_in_use(settings: Settings) -> LLM | None:
    """Without our own AI, answers are still collected, only without a sentiment."""
    try:
        return build_llm(settings)
    except FakeInProductionError as error:
        log.error("visibility_sentiment_not_set_up", reason=str(error))
        return None


def find_run(session: Session, week: str) -> VisibilityRun | None:
    return session.scalar(select(VisibilityRun).where(VisibilityRun.week == week))


def prepare_run(
    session: Session, week: str, engines: Iterable[EngineName], *, retry_failed: bool = False
) -> VisibilityRun | None:
    """Add what this week's run still lacks. None if there is no run and nothing to ask."""
    engines = list(engines)
    lock_profile(session)
    run = find_run(session, week)
    questions = session.scalars(
        select(BuyerQuestion).where(BuyerQuestion.active).order_by(BuyerQuestion.key)
    ).all()
    if not questions or not engines:
        return run
    if run is None:
        run = VisibilityRun(week=week)
        session.add(run)
        session.flush()
    results = {
        (result.engine, result.question_key): result
        for result in session.scalars(
            select(VisibilityResult).where(VisibilityResult.run_id == run.id)
        )
    }
    for engine in engines:
        for question in questions:
            result = results.get((engine, question.key))
            if result is None:
                session.add(
                    VisibilityResult(
                        run_id=run.id,
                        engine=engine,
                        question=question.text,
                        question_key=question.key,
                        status=ResultStatus.PENDING,
                    )
                )
            elif retry_failed and result.status == ResultStatus.FAILED:
                result.status = ResultStatus.PENDING
                result.error = None
    session.flush()
    return run


@organization_job(time_limit_seconds=TIME_LIMIT_SECONDS)
def check_visibility(session: Session, week: str) -> None:
    """Ask everything this week's run still needs."""
    settings = Settings()
    engines = metered_engines(session, engines_in_use(settings))
    llm = llm_in_use(settings)
    llm = metered_llm(session, llm) if llm else None
    tracked = tracked_names(session)
    if tracked is None:
        log.info("visibility_check_skipped", reason="no confirmed brand name")
        return
    run = prepare_run(session, week, [engine.name for engine in engines])
    if run is None:
        return
    run_id = run.id
    session.commit()
    # Looks again after giving up the lock: a request may have added work just before that,
    # and its own job left because this one was still busy.
    while has_pending(session, run_id):
        with only_worker(session) as alone:
            if not alone:
                return
            ask_pending(session, run_id, engines, tracked, llm)
    tell_people(session, run_id, engines)


@system_job()
def start_weekly_visibility_checks(context: JobContext, week: str) -> None:
    with all_organizations_session(context.engine) as session:
        questions = session.execute(
            select(BuyerQuestion.organization_id, func.count())
            .where(BuyerQuestion.active)
            .group_by(BuyerQuestion.organization_id)
        ).all()
    engines = len(Settings().ai_engines)
    for organization_id, count in questions:
        with organization_session(context.engine, organization_id) as session:
            try:
                check_limit(session, Meter.VISIBILITY_CHECKS, count * engines)
            except LimitReached:
                log.info("weekly_visibility_check_skipped", organization_id=str(organization_id))
                continue
        check_visibility.send_once(context.broker, organization_id, week, week)


@system_job()
def delete_old_answers(context: JobContext, day: str) -> None:
    """Remove answer texts of engines whose terms do not allow keeping them. Numbers stay."""
    now = datetime.now(UTC)
    with all_organizations_session(context.engine) as session:
        for engine, days in Settings().ai_answer_days.items():
            session.execute(
                update(VisibilityResult)
                .where(
                    VisibilityResult.engine == engine,
                    VisibilityResult.answer.is_not(None),
                    VisibilityResult.asked_at < now - timedelta(days=days),
                )
                .values(answer=None, citation_marks=None, answer_deleted_at=now)
            )
        session.commit()


def tell_people(session: Session, run_id: uuid.UUID, engines: Sequence[AIEngine]) -> None:
    """Announce a finished run once, and each engine that answered nothing in it."""
    rows = session.execute(
        select(VisibilityResult.engine, VisibilityResult.status, func.count())
        .where(VisibilityResult.run_id == run_id)
        .group_by(VisibilityResult.engine, VisibilityResult.status)
    ).all()
    counts = {(engine, status): count for engine, status, count in rows}
    if any(status == ResultStatus.PENDING for _, status in counts):
        return  # Added just now. The job sent for them will do this.
    if any(status == ResultStatus.ANSWERED for _, status in counts):
        notify(
            session,
            Kind.VISIBILITY_REPORT_READY,
            Permission.VIEW_ANALYTICS,
            VisibilityReportReady(run_id=run_id),
            dedupe_key=str(run_id),
        )
    # One that was switched off since then is not a failure to act on.
    for name in (engine.name for engine in engines):
        if (name, ResultStatus.FAILED) in counts and (name, ResultStatus.ANSWERED) not in counts:
            notify(
                session,
                Kind.VISIBILITY_ENGINE_FAILED,
                Permission.MANAGE_INTEGRATIONS,
                VisibilityEngineFailed(run_id=run_id, engine=name),
                dedupe_key=f"{run_id}:{name}",
            )


def has_pending(session: Session, run_id: uuid.UUID) -> bool:
    found = session.scalar(pending_results(run_id).with_only_columns(VisibilityResult.id).limit(1))
    session.commit()
    return found is not None


def pending_results(run_id: uuid.UUID) -> Select[tuple[VisibilityResult]]:
    return select(VisibilityResult).where(
        VisibilityResult.run_id == run_id, VisibilityResult.status == ResultStatus.PENDING
    )


@contextmanager
def only_worker(session: Session) -> Iterator[bool]:
    """Yields False if another worker is asking for this organization, so nothing is paid twice.

    Postgres gives the lock back by itself if the worker dies. It needs its own connection,
    because the session returns its connection after each commit.
    """
    engine = session.get_bind()
    assert isinstance(engine, Engine)
    key = func.hashtextextended(f"visibility:{session.info[ORGANIZATION]}", 0)
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        alone = bool(connection.scalar(select(func.pg_try_advisory_lock(key))))
        try:
            yield alone
        finally:
            if alone:
                connection.execute(select(func.pg_advisory_unlock(key)))


def ask_pending(
    session: Session,
    run_id: uuid.UUID,
    engines: Sequence[AIEngine],
    tracked: Tracked,
    llm: LLM | None,
) -> None:
    """Ask several at once and save each answer as it arrives. One failure stops no others."""
    by_name = {engine.name.value: engine for engine in engines}
    waiting = [
        (result.id, result.engine, result.question)
        for result in session.scalars(
            pending_results(run_id).order_by(VisibilityResult.question_key, VisibilityResult.engine)
        )
    ]
    session.commit()  # No transaction stays open while the engines think.
    pool = ThreadPoolExecutor(CALLS_AT_ONCE)
    try:
        calls = {
            pool.submit(ask_and_check, by_name.get(name), name, question, tracked, llm): result_id
            for result_id, name, question in waiting
        }
        for call in as_completed(calls):
            save_reply(session, calls[call], call.result(), tracked)
            session.commit()
    finally:
        pool.shutdown(cancel_futures=True)


def ask_and_check(
    engine: AIEngine | None, name: str, question: str, tracked: Tracked, llm: LLM | None
) -> CheckedAnswer | str:
    """Runs in a thread, so it must not touch the database."""
    answer = ask(engine, name, question)
    if isinstance(answer, str):
        return answer
    text = storable(answer.text)[:MAX_ANSWER_LENGTH]
    brand, *competitors = find_mentions(text, [tracked.brand, *tracked.competitors])
    sentiment: Sentiment | None = Sentiment.NONE
    if brand.mentioned:
        sentiment = judge_sentiment(llm, tracked.brand, text) if llm else None
    return CheckedAnswer(answer, text, brand, competitors, sentiment)


def ask(engine: AIEngine | None, name: str, question: str) -> EngineAnswer | str:
    """The answer, or a short reason why there is none."""
    if engine is None:
        return f"{name}: not set up any more"
    try:
        answer = engine.ask(question)
    except ProviderError as error:
        log.warning("visibility_answer_failed", engine=name, error=str(error))
        return str(error)
    except Exception as error:
        log.error("visibility_answer_failed", engine=name, error=type(error).__name__)
        report_error(error, engine=name)
        return f"{name}: unexpected error"
    if not answer.text.strip():
        return f"{name}: gave an empty answer"
    return answer


def save_reply(
    session: Session, result_id: uuid.UUID, reply: CheckedAnswer | str, tracked: Tracked
) -> None:
    result = session.get(VisibilityResult, result_id)
    if result is None:
        return
    result.asked_at = datetime.now(UTC)
    if isinstance(reply, str):
        result.status = ResultStatus.FAILED
        result.error = storable(reply)[:200]
        return
    answer = reply.answer
    sources = read_sources(answer.cited_urls, tracked.website)
    result.status = ResultStatus.ANSWERED
    result.error = None
    result.answer = reply.text
    result.citation_marks = citation_marks(reply, [source.url for source in sources])
    result.searched_web = answer.searched_web
    result.model = storable(answer.model)[:200]
    result.brand_mentioned = reply.brand.mentioned
    result.brand_position = reply.brand.position
    result.brand_sentiment = reply.sentiment
    result.competitors = [
        {"name": found.name, "mentioned": found.mentioned, "position": found.position}
        for found in reply.competitors
    ]
    for position, source in enumerate(sources, 1):
        session.add(
            Citation(
                result_id=result.id,
                position=position,
                url=source.url,
                domain=source.domain,
                own_site=source.own_site,
                thread_platform=source.thread.platform if source.thread else None,
                thread_external_id=source.thread.external_id if source.thread else None,
                community=source.thread.community if source.thread else None,
            )
        )


def citation_marks(reply: CheckedAnswer, urls: list[str]) -> list[dict[str, int]]:
    """Where the kept text cites each source."""
    if not reply.answer.text.startswith(reply.text):
        return []  # Characters were removed, so the places no longer fit.
    marks = []
    for citation in reply.answer.citations:
        source = read_source(citation.url, None)
        if source and source.url in urls and citation.start < citation.end <= len(reply.text):
            place = urls.index(source.url) + 1
            marks.append({"source": place, "start": citation.start, "end": citation.end})
    return marks


def storable(text: str) -> str:
    """Postgres refuses null characters and broken Unicode."""
    return text.replace("\x00", "").encode("utf-8", "replace").decode("utf-8")
