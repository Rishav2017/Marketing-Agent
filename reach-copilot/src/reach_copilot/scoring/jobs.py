"""Scoring threads with the AI.

    with scoring_afterwards(session): ...           # around the searches of a scan
    score_new_threads(session)                      # anywhere else, after a commit
    score_with_full_text(session, thread.id, text)  # after a person added the thread's text

Both commit the session they are given, because they hold no connection while the AI thinks.
"""

import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from reach_copilot.jobs.job import JobContext, organization_job, system_job, tracked_job
from reach_copilot.jobs.runs import Run, RunFailed
from reach_copilot.monitoring import report_error
from reach_copilot.notifications.kinds import Kind, OpportunitiesFound
from reach_copilot.notifications.notify import notify
from reach_copilot.notifications.outages import tell_if_down, tell_service_is_down
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.build import build_llm
from reach_copilot.providers.llm import LLM, LLMError, LLMResult
from reach_copilot.providers.services import Service, is_down
from reach_copilot.scoring.ai import MAX_TEXT_LENGTH, assess_thread, describe_product
from reach_copilot.scoring.assessment import ThreadAssessment
from reach_copilot.scoring.models import BasedOn, ThreadScore
from reach_copilot.scoring.service import refresh_scores, save_assessment
from reach_copilot.settings import Settings
from reach_copilot.tenancy import all_organizations_session
from reach_copilot.threads.models import Thread, ThreadFinding, ThreadStatus
from reach_copilot.threads.service import lock_threads
from reach_copilot.threads.text_intake import lock_text, thread_text
from reach_copilot.usage.limits import LimitReached, check_limit
from reach_copilot.usage.metered import metered_llm
from reach_copilot.usage.meters import Meter

log = structlog.get_logger(__name__)

# Asked about at the same time, each in its own request.
BATCH_SIZE = 6
# Older threads wait, however many searches found them: a late reply helps nobody.
RECENT = timedelta(days=7)
# A thread being asked about is left alone for this long, also if its worker died.
CLAIM = timedelta(hours=1)
# Unusable answers to one thread before we stop asking about it.
MAX_FAILURES = 3
JOB_TIME_LIMIT_SECONDS = 30 * 60


@dataclass(frozen=True)
class ScoringSummary:
    scored: int = 0
    failed: int = 0
    # High-intent opportunities that people were just told about.
    announced: int = 0


@dataclass(frozen=True)
class Question:
    thread_id: uuid.UUID
    thread: dict[str, str | None]


@dataclass(frozen=True)
class NoAnswer:
    # True if the AI replied with something unusable, False if it could not be reached.
    unusable: bool
    # True if the service failed, False if it was our own mistake.
    down: bool = False


@contextmanager
def scoring_afterwards(session: Session) -> Iterator[None]:
    """Score what a scan found, also when it gives up early with RunFailed.

    After any other error the queue runs the scan again, and scoring waits for that.
    """
    reason = None
    try:
        yield
    except RunFailed as error:
        reason = error
    session.commit()
    score_new_threads(session)
    if reason:
        raise reason


def score_new_threads(session: Session) -> ScoringSummary:
    """Score every thread without a score, newest first, and tell people about good ones.

    Also brings older totals up to date with what the scan found. Never raises because of the
    AI. What is left, because the AI is down or the daily limit is reached, waits for the next
    scan or the daily job. Several can run at once: each takes different threads.
    """
    refresh_scores(session, datetime.now(UTC))
    product = describe_product(session)
    session.commit()
    if product is None:
        log.info("scoring_skipped", reason="no confirmed product")
        return ScoringSummary()

    settings = Settings()
    llm = metered_llm(session, build_llm(settings))
    scored = failed = 0
    while questions := claim_threads(session, settings.scoring_daily_limit):
        try:
            check_limit(session, Meter.AI_ANALYSES, len(questions))
        except LimitReached:
            log.info("scoring_stopped", reason="the plan's limit is reached")
            break  # These threads can be taken again once their claim ends.
        asked_at = datetime.now(UTC)
        with ThreadPoolExecutor(BATCH_SIZE) as pool:
            answers = list(pool.map(lambda question: ask(llm, product, question), questions))
        lock_threads(session)
        for question, answer in zip(questions, answers, strict=True):
            if isinstance(answer, LLMResult):
                scored += 1
                save_assessment(
                    session,
                    question.thread_id,
                    answer,
                    BasedOn.SNIPPET,
                    asked_at,
                    now=datetime.now(UTC),
                )
                continue
            failed += 1
            thread = session.get(Thread, question.thread_id)
            if thread is not None and answer.unusable:
                thread.scoring_failures += 1
        session.commit()
        if all(isinstance(answer, NoAnswer) and not answer.unusable for answer in answers):
            log.warning("scoring_stopped", reason="the AI cannot be reached")
            if any(isinstance(answer, NoAnswer) and answer.down for answer in answers):
                tell_service_is_down(session, Service.AI)
                session.commit()
            break
    announced = announce(session)
    log.info("threads_scored", scored=scored, failed=failed, announced=announced)
    return ScoringSummary(scored, failed, announced)


def score_with_full_text(session: Session, thread_id: uuid.UUID, text: str) -> bool:
    """Score one thread again from its full text, with the stronger model.

    Raises LLMError if there is no usable answer, and LimitReached if the plan allows no more;
    an earlier score then stays. False if there was nothing to do: no confirmed product, or the
    thread is gone. The AI's sentence is kept only while `text` is the thread's saved text.
    """
    product = describe_product(session)
    thread = session.get(Thread, thread_id, populate_existing=True)
    if product is None or thread is None:
        session.commit()
        return False
    content = thread_content(thread) | {"text": text[:MAX_TEXT_LENGTH]}
    session.commit()
    check_limit(session, Meter.AI_ANALYSES)
    llm = metered_llm(session, build_llm(Settings()))
    asked_at = datetime.now(UTC)
    answer = assess_thread(llm, product, content, BasedOn.FULL_TEXT)
    lock_threads(session)
    kept = lock_text(session, thread_id)
    saved = save_assessment(
        session,
        thread_id,
        answer,
        BasedOn.FULL_TEXT,
        asked_at,
        now=datetime.now(UTC),
        keep_reason=kept is not None and kept.whole == text,
    )
    session.commit()
    return saved is not None


def thread_content(thread: Thread) -> dict[str, str | None]:
    return {
        "community": thread.community,
        "title": thread.title,
        "snippet": thread.snippet,
    }


def claim_threads(session: Session, daily_limit: int) -> list[Question]:
    """Take the next few threads, so that no other worker pays for them too."""
    lock_threads(session)
    now = datetime.now(UTC)
    assessed = session.scalar(
        select(func.count(ThreadScore.id)).where(ThreadScore.assessed_at > now - timedelta(days=1))
    )
    unscored = Thread.score_total.is_(None)
    claimed = session.scalar(
        select(func.count(Thread.id)).where(unscored, Thread.scoring_claimed_until > now)
    )
    room = daily_limit - (assessed or 0) - (claimed or 0)
    if room <= 0:
        session.commit()
        log.warning("scoring_limit_reached", limit=daily_limit)
        return []
    # One scan can find more than a day's limit. What several searches found is likelier to fit.
    searches = (
        select(func.count(ThreadFinding.query_key.distinct()))
        .where(ThreadFinding.thread_id == Thread.id)
        .correlate(Thread)
        .scalar_subquery()
    )
    threads = session.scalars(
        select(Thread)
        .where(
            unscored,
            or_(Thread.title.is_not(None), Thread.snippet.is_not(None)),
            Thread.status != ThreadStatus.DISMISSED,
            Thread.scoring_failures < MAX_FAILURES,
            or_(Thread.scoring_claimed_until.is_(None), Thread.scoring_claimed_until <= now),
        )
        .order_by(
            (Thread.first_seen_at > now - RECENT).desc(),
            searches.desc(),
            Thread.first_seen_at.desc(),
            Thread.id.desc(),
        )
        .limit(min(BATCH_SIZE, room))
    ).all()
    questions = [Question(thread.id, thread_content(thread)) for thread in threads]
    for thread in threads:
        thread.scoring_claimed_until = now + CLAIM
    session.commit()
    return questions


def ask(
    llm: LLM, product: dict[str, Any], question: Question
) -> LLMResult[ThreadAssessment] | NoAnswer:
    try:
        return assess_thread(llm, product, question.thread, BasedOn.SNIPPET)
    except LLMError as error:
        log.warning("thread_not_scored", thread_id=str(question.thread_id), error=str(error))
        return NoAnswer(unusable=not is_down(error), down=is_down(error))
    except Exception as error:
        log.error(
            "thread_not_scored", thread_id=str(question.thread_id), error=type(error).__name__
        )
        report_error(error, job="score_new_threads")
        return NoAnswer(unusable=False)


def announce(session: Session) -> int:
    """One message for all new high-intent opportunities. Each is announced once."""
    lock_threads(session)
    new = session.scalars(select(ThreadScore).where(ThreadScore.announced.is_(False))).all()
    for score in new:
        score.announced = True
    if new:
        # The flags above are saved with the message, so this key never needs to repeat.
        notify(
            session,
            Kind.OPPORTUNITIES_FOUND,
            Permission.VIEW_WORK,
            OpportunitiesFound(count=len(new)),
            dedupe_key=str(uuid.uuid4()),
        )
    session.commit()
    return len(new)


@organization_job(time_limit_seconds=JOB_TIME_LIMIT_SECONDS)
def score_threads(session: Session) -> None:
    score_new_threads(session)


@system_job()
def start_daily_scoring(context: JobContext, day: str) -> None:
    """Threads grow older, and some may have been left without a score."""
    with all_organizations_session(context.engine) as session:
        organization_ids = session.scalars(select(Thread.organization_id).distinct()).all()
    for organization_id in organization_ids:
        score_threads.send_once(context.broker, organization_id, day)


@tracked_job(time_limit_seconds=JOB_TIME_LIMIT_SECONDS)
def score_added_text(session: Session, run: Run, thread_id: str) -> None:
    """Started when a person adds a thread's text. Reads the text here, so no message holds it."""
    text = thread_text(session, uuid.UUID(thread_id))
    if text is None:
        return  # Deleted again, or the thread was dismissed.
    run.report("scoring_thread")
    try:
        score_with_full_text(session, uuid.UUID(thread_id), text.whole)
    except LimitReached as error:
        raise RunFailed(error.code, f"The text was saved. {error.message}") from None
    except LLMError as error:
        log.warning("thread_not_scored", thread_id=thread_id, error=str(error))
        tell_if_down(session, Service.AI, error)
        session.commit()
        raise RunFailed(
            "not_scored", "The text was saved, but the thread could not be scored from it."
        ) from None


@tracked_job(time_limit_seconds=JOB_TIME_LIMIT_SECONDS)
def recalculate_scores(session: Session, run: Run) -> None:
    """After a change of weights. Does not ask the AI."""
    refresh_scores(
        session,
        datetime.now(UTC),
        lambda done, total: run.report("recalculating_scores", done, total),
    )
