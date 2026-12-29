"""Recording what paid services use up.

    llm = metered_llm(session, build_llm(Settings()))
    embeddings = metered_embeddings(session, build_embeddings(Settings()))
    engines = metered_engines(session, build_ai_engines(Settings()))

Use the result like the original. The session only says which organization pays: each use is
saved at once in a transaction of its own, so it stays when the caller rolls back. Google
searches need nothing, because `google_search()` already records them.

Recording never fails the work. If the database cannot be reached, the numbers go to the log
as `usage_not_recorded`.
"""

import uuid
from collections.abc import Iterable
from datetime import UTC, datetime

import structlog
from sqlalchemy import URL
from sqlalchemy.orm import Session

from reach_copilot.monitoring import report_error
from reach_copilot.providers.ai_engines import AIEngine, EngineAnswer, EngineName
from reach_copilot.providers.embeddings import EmbeddingProvider
from reach_copilot.providers.llm import LLM, Purpose
from reach_copilot.providers.uses import Attempt, Report, TokenUsage, Use, reported
from reach_copilot.settings import Settings
from reach_copilot.usage.config import prices
from reach_copilot.usage.connection import scope_of, usage_session
from reach_copilot.usage.limits import release_hold, warn_if_near_limit
from reach_copilot.usage.meters import Meter
from reach_copilot.usage.models import Operation, UsageRecord

log = structlog.get_logger(__name__)


def metered_llm(session: Session, llm: LLM) -> LLM:
    return llm.reporting_to(recorder(session, Operation.AI))


def metered_embeddings[E: EmbeddingProvider](session: Session, embeddings: E) -> E:
    return embeddings.reporting_to(recorder(session, Operation.EMBEDDING))


def metered_engines(session: Session, engines: Iterable[AIEngine]) -> list[AIEngine]:
    report = recorder(session, Operation.VISIBILITY_CHECK)
    return [MeteredEngine(engine, report) for engine in engines]


class MeteredEngine:
    def __init__(self, engine: AIEngine, report: Report) -> None:
        self._engine = engine
        self._report = report

    @property
    def name(self) -> EngineName:
        return self._engine.name

    def ask(self, question: str) -> EngineAnswer:
        with reported(self._report) as attempts:
            attempts.append(Attempt(self.name.value))  # until its usage is known
            answer = self._engine.ask(question)
            attempts[-1] = Attempt(answer.model, answer.usage)
            return answer


def recorder(session: Session, operation: Operation) -> Report:
    url, organization_id = scope_of(session)
    return lambda use: record_use(url, organization_id, operation, use)


def record_use(url: URL, organization_id: uuid.UUID, operation: Operation, use: Use) -> None:
    """Save one use, end its hold and warn if a limit is near. Never raises an Exception."""
    known = [attempt.usage for attempt in use.attempts if attempt.usage]
    tokens = sum(known, TokenUsage()) if known else None
    quantity = len(use.attempts) if operation == Operation.SEARCH else 1
    record = UsageRecord(
        operation=operation,
        purpose=use.purpose,
        model=use.attempts[-1].model[:200],
        quantity=quantity,
        input_tokens=tokens.input_tokens if tokens else None,
        output_tokens=tokens.output_tokens if tokens else None,
        succeeded=use.succeeded,
    )
    facts = {
        "organization_id": str(organization_id),
        "operation": operation.value,
        "purpose": use.purpose,
        "attempts": [str(attempt) for attempt in use.attempts],
    }
    try:
        record.cost_usd = prices(Settings()).cost(use.attempts, datetime.now(UTC).date())
        with usage_session(url, organization_id) as session:
            session.add(record)
            session.commit()
    except Exception as error:
        log.error("usage_not_recorded", error=type(error).__name__, **facts)
        report_error(error, operation=operation.value)
        return
    meter = meter_of(operation, use.purpose)
    if meter is None or not (use.succeeded or operation == Operation.SEARCH):
        return  # It used up none of the plan. See MONTHLY in meters.py.
    try:
        with usage_session(url, organization_id) as session:
            release_hold(session, meter, quantity)
            warn_if_near_limit(session, meter)
            session.commit()
    except Exception as error:
        log.error("usage_not_checked_against_limit", error=type(error).__name__, **facts)


def meter_of(operation: Operation, purpose: str | None) -> Meter | None:
    match operation:
        case Operation.AI:
            return Meter.DRAFTS if purpose == Purpose.DRAFTING else Meter.AI_ANALYSES
        case Operation.SEARCH:
            return Meter.SEARCHES
        case Operation.VISIBILITY_CHECK:
            return Meter.VISIBILITY_CHECKS
    return None  # Embeddings cost money but have no limit.
