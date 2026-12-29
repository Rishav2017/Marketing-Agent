"""Saving scores and keeping their totals right.

The AI's ratings are saved once. The total also depends on the thread's place on Google, its
age, the organization's weights and the rules, which change without the AI. Each score keeps
the values it was calculated with, and `refresh_scores` calculates again those where one has
changed. It runs after every scan, after a change of weights, and once a day for age.

Everything that writes scores holds `lock_threads`, as scans do, until it commits.
"""

import uuid
from collections.abc import Callable
from datetime import datetime
from itertools import batched

from sqlalchemy import case, or_, select
from sqlalchemy.orm import Session

from reach_copilot.providers.llm import LLMResult
from reach_copilot.scoring.ai import SCORING_PROMPT_VERSION
from reach_copilot.scoring.assessment import IntentLevel, ThreadAssessment
from reach_copilot.scoring.models import BasedOn, SavedWeights, ThreadScore
from reach_copilot.scoring.rules import (
    BEYOND_FIRST_PAGE,
    SCORING_RULES_VERSION,
    ScoringWeights,
    recency_changes_at,
    score_thread,
)
from reach_copilot.threads.models import Thread
from reach_copilot.threads.service import lock_threads
from reach_copilot.threads.text import clean

REFRESH_BATCH = 500

# A thread that was checked and has no place dropped off page one. One that no ordinary search
# has found was never checked, so its place is unknown; a place among fresh results is no rank.
POSITION_SQL = case(
    (Thread.google_position.is_not(None), Thread.google_position),
    (Thread.google_position_checked_at.is_not(None), BEYOND_FIRST_PAGE),
)


def position_to_score(thread: Thread) -> int | None:
    """The same as POSITION_SQL."""
    if thread.google_position is None and thread.google_position_checked_at is not None:
        return BEYOND_FIRST_PAGE
    return thread.google_position


def current_weights(session: Session) -> tuple[ScoringWeights, int]:
    """The weights in force and their version, which is 0 for the defaults."""
    saved = session.scalar(select(SavedWeights).execution_options(populate_existing=True))
    if saved is None:
        return ScoringWeights(), 0
    return ScoringWeights.model_validate(saved.weights), saved.version


def save_weights(session: Session, weights: ScoringWeights) -> None:
    """Does not commit. Call `lock_threads` first, and refresh the scores afterwards."""
    saved = session.scalar(select(SavedWeights))
    if saved is None:
        saved = SavedWeights(version=0)
        session.add(saved)
    saved.weights = weights.model_dump()
    saved.version += 1
    session.flush()


def save_assessment(
    session: Session,
    thread_id: uuid.UUID,
    answer: LLMResult[ThreadAssessment],
    based_on: BasedOn,
    asked_at: datetime,
    now: datetime,
    *,
    keep_reason: bool = True,
) -> ThreadScore | None:
    """Score a thread from the AI's answer. Does not commit; call `lock_threads` first.

    Do not keep the reason if the text it was drawn from is gone.

    None if the thread is gone, or already has a score from more text or a later question.
    """
    thread = session.get(Thread, thread_id, populate_existing=True)
    if thread is None:
        return None
    weights, weights_version = current_weights(session)
    score = session.scalar(
        select(ThreadScore)
        .where(ThreadScore.thread_id == thread_id)
        .execution_options(populate_existing=True)
    )
    if score is None:
        score = ThreadScore(thread_id=thread_id)
    elif based_on == BasedOn.SNIPPET or (
        score.based_on == BasedOn.FULL_TEXT and score.assessed_at > asked_at
    ):
        return None

    said = answer.output
    score.intent_type = said.intent_type
    score.buyer_intent = said.buyer_intent
    score.product_relevance = said.product_relevance
    score.problem_alignment = said.problem_alignment
    score.audience_fit = said.audience_fit
    # Never with a username.
    reason = clean(said.reason, len(said.reason), thread.platform) or "-"
    score.reason = reason if keep_reason else None
    score.model = answer.model[:200]
    score.prompt_version = SCORING_PROMPT_VERSION
    score.based_on = based_on
    score.assessed_at = asked_at
    calculate(score, thread, weights, weights_version, now)
    # Whoever added the full text is looking at the thread already.
    score.announced = not (
        based_on == BasedOn.SNIPPET
        and score.is_opportunity
        and score.intent_level is IntentLevel.HIGH
    )
    session.add(score)
    session.flush()
    return score


def calculate(
    score: ThreadScore,
    thread: Thread,
    weights: ScoringWeights,
    weights_version: int,
    now: datetime,
) -> None:
    """Work out the total from the saved ratings and today's facts."""
    position = position_to_score(thread)
    result = score_thread(
        ThreadAssessment.model_validate(
            {name: getattr(score, name) for name in ThreadAssessment.model_fields}
            | {"reason": score.reason or "-"}  # no part of the total
        ),
        google_position=position,
        posted_at=thread.posted_at,
        now=now,
        weights=weights,
    )
    score.total = result.total
    score.is_opportunity = result.is_opportunity
    score.breakdown = [line.model_dump(mode="json") for line in result.breakdown]
    score.rules_version = result.rules_version
    score.weights_version = weights_version
    score.google_position = position
    score.posted_at = thread.posted_at
    score.recency_changes_at = recency_changes_at(thread.posted_at, now)
    # Copies that let the list filter and sort quickly.
    thread.score_total = result.total
    thread.is_opportunity = result.is_opportunity
    thread.intent_type = result.intent_type


def refresh_scores(
    session: Session, now: datetime, on_progress: Callable[[int, int], None] | None = None
) -> int:
    """Calculate outdated totals again, without the AI. Commits after each batch.

    Safe to repeat or stop at any point: what is left is still outdated.
    """
    _, weights_version = current_weights(session)
    outdated = session.scalars(
        select(ThreadScore.id)
        .join(Thread, Thread.id == ThreadScore.thread_id)
        .where(
            or_(
                ThreadScore.weights_version != weights_version,
                ThreadScore.rules_version != SCORING_RULES_VERSION,
                ThreadScore.google_position.is_distinct_from(POSITION_SQL),
                ThreadScore.posted_at.is_distinct_from(Thread.posted_at),
                ThreadScore.recency_changes_at < now,
            )
        )
        .order_by(ThreadScore.id)
    ).all()
    session.commit()
    done = 0
    for batch in batched(outdated, REFRESH_BATCH):
        if on_progress:
            on_progress(done, len(outdated))
        lock_threads(session)
        weights, weights_version = current_weights(session)
        pairs = session.execute(
            select(ThreadScore, Thread)
            .join(Thread, Thread.id == ThreadScore.thread_id)
            .where(ThreadScore.id.in_(batch))
            .execution_options(populate_existing=True)
        )
        for score, thread in pairs:
            calculate(score, thread, weights, weights_version, now)
        session.commit()
        done += len(batch)
    return done
