"""Buyer questions, starting a check, and what each engine answered."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import Query, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select

from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.platforms.base import Platform
from reach_copilot.providers.ai_engines import EngineName
from reach_copilot.providers.build import build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.metered import metered_llm
from reach_copilot.usage.meters import Meter
from reach_copilot.visibility.measures import EngineNumbers, Sample, measure
from reach_copilot.visibility.models import (
    BuyerQuestion,
    Citation,
    ResultStatus,
    Sentiment,
    VisibilityResult,
    VisibilityRun,
)
from reach_copilot.visibility.names import tracked_names
from reach_copilot.visibility.questions import (
    MAX_QUESTIONS,
    add_questions,
    clean_question,
    count_questions,
    edit_question,
    remove_question,
    suggest_questions,
)
from reach_copilot.visibility.runs import check_visibility, engines_in_use, prepare_run, week_of

router = organization_router("/visibility", tags=["visibility"])

CanView = Annotated[Access, allow(Permission.VIEW_ANALYTICS)]
CanManage = Annotated[Access, allow(Permission.MANAGE_DISCOVERY)]
Page = Annotated[int, Query(ge=1, le=10_000)]
PageSize = Annotated[int, Query(ge=1, le=100)]
Week = Annotated[str, Query(pattern=r"^\d{4}-W\d{2}$")]


class QuestionView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    text: str
    active: bool
    created_at: datetime


class QuestionPage(BaseModel):
    items: list[QuestionView]
    total: int
    page: int
    page_size: int


class NewQuestions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: Annotated[list[str], Field(min_length=1, max_length=MAX_QUESTIONS)]


class AddedQuestions(BaseModel):
    added: list[QuestionView]
    # How many were already in the list, or sent twice.
    already_present: int


class QuestionChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str | None = None
    active: bool | None = None


class Suggestions(BaseModel):
    questions: list[str]


def cleaned(text: str, *location: str | int) -> str:
    """Report a bad text the same way as any other invalid input."""
    try:
        return clean_question(text)
    except ValueError as error:
        problem = {
            "type": "value_error",
            "loc": ("body", *location),
            "msg": str(error),
            "input": text,
        }
        raise RequestValidationError([problem]) from None


@router.get("/questions")
def list_questions(
    access: CanView, active: bool | None = None, page: Page = 1, page_size: PageSize = 50
) -> QuestionPage:
    """In alphabetical order. `active=false` shows the paused ones."""
    query = select(BuyerQuestion)
    if active is not None:
        query = query.where(BuyerQuestion.active.is_(active))
    rows = access.session.scalars(
        query.order_by(BuyerQuestion.key).limit(page_size).offset((page - 1) * page_size)
    )
    return QuestionPage(
        items=[QuestionView.model_validate(row) for row in rows],
        total=count_questions(access.session, active=active),
        page=page,
        page_size=page_size,
    )


@router.post("/questions", status_code=201)
def add(body: NewQuestions, access: CanManage) -> AddedQuestions:
    """Add one or many, typed or accepted from the suggestions."""
    texts = [cleaned(text, "items", i) for i, text in enumerate(body.items)]
    rows = add_questions(access.session, texts)
    added = [QuestionView.model_validate(row) for row in rows]
    access.session.commit()
    return AddedQuestions(added=added, already_present=len(texts) - len(added))


suggestion_limit = paid_limit("question-suggestions", 20, Permission.MANAGE_DISCOVERY)
run_limit = paid_limit("visibility-runs", 10, Permission.MANAGE_DISCOVERY)


@router.post("/questions/suggest", dependencies=[suggestion_limit])
def suggest(request: Request, access: CanManage) -> Suggestions:
    """Ideas based on the confirmed profile. Save the chosen ones with POST /questions."""
    check_limit(access.session, Meter.AI_ANALYSES)
    llm = metered_llm(access.session, build_llm(request.app.state.settings))
    try:
        return Suggestions(questions=suggest_questions(access.session, llm))
    except ProviderError as error:
        raise ApiError(
            503, "suggestions_unavailable", "No suggestions could be made. Try again later."
        ) from error


@router.patch("/questions/{question_id}")
def edit(question_id: uuid.UUID, body: QuestionChanges, access: CanManage) -> QuestionView:
    """Change the text, or pause and resume with `active`."""
    text = None if body.text is None else cleaned(body.text, "text")
    question = edit_question(access.session, question_id, text=text, active=body.active)
    view = QuestionView.model_validate(question)
    access.session.commit()
    return view


@router.delete("/questions/{question_id}", status_code=204)
def remove(question_id: uuid.UUID, access: CanManage) -> None:
    """Answers to it that were already collected stay."""
    remove_question(access.session, question_id)
    access.session.commit()


class RunView(BaseModel):
    """Progress of this week's check, over all engines and questions."""

    week: str
    answered: int
    failed: int
    pending: int


@router.post("/runs", status_code=202, dependencies=[run_limit])
def start_run(request: Request, access: CanManage) -> RunView:
    """Check now. In a week that was already checked, only new questions and failed answers
    are asked. Follow the progress with GET /engines."""
    if tracked_names(access.session) is None:
        raise ApiError(
            409, "brand_missing", "Add your company or product name to the profile first."
        )
    engines = [engine.name for engine in engines_in_use(request.app.state.settings)]
    if not engines:
        raise ApiError(409, "no_engines", "No AI engine is set up.")
    if not count_questions(access.session, active=True):
        raise ApiError(409, "no_questions", "Add or resume a question first.")
    week = week_of(datetime.now(UTC))
    run = prepare_run(access.session, week, engines, retry_failed=True)
    counts: dict[str, int] = {}
    if run is not None:
        rows = access.session.execute(
            select(VisibilityResult.status, func.count())
            .where(VisibilityResult.run_id == run.id)
            .group_by(VisibilityResult.status)
        )
        counts = {status: count for status, count in rows}
    # Refusing also undoes the prepared run, so nothing is left waiting.
    check_limit(access.session, Meter.VISIBILITY_CHECKS, counts.get(ResultStatus.PENDING, 0))
    access.session.commit()
    if counts.get(ResultStatus.PENDING):
        check_visibility.send(request.app.state.broker, access.organization_id, week)
    return RunView(
        week=week,
        answered=counts.get(ResultStatus.ANSWERED, 0),
        failed=counts.get(ResultStatus.FAILED, 0),
        pending=counts.get(ResultStatus.PENDING, 0),
    )


class EnginesView(BaseModel):
    """There is no combined number on purpose: engines differ, so show them side by side."""

    engines: list[EngineNumbers]


@router.get("/engines")
def engine_numbers(access: CanView, weeks: Annotated[int, Query(ge=1, le=53)] = 12) -> EnginesView:
    """Numbers per engine for the latest weeks that were checked."""
    latest = select(VisibilityRun.id).order_by(VisibilityRun.week.desc()).limit(weeks)
    rows = access.session.execute(
        select(
            VisibilityResult.engine,
            VisibilityRun.week,
            VisibilityResult.question_key,
            VisibilityResult.status,
            VisibilityResult.brand_mentioned,
            VisibilityResult.competitors,
        )
        .join(VisibilityRun, VisibilityRun.id == VisibilityResult.run_id)
        .where(VisibilityRun.id.in_(latest))
    )
    return EnginesView(engines=measure(Sample(*row) for row in rows))


class CompetitorMention(BaseModel):
    name: str
    mentioned: bool
    position: int | None


class SourceView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    url: str
    domain: str
    own_site: bool | None
    thread_platform: Platform | None
    thread_external_id: str | None
    community: str | None


class CitationMark(BaseModel):
    """Characters `start` to `end` of the answer cite `sources[source - 1]`."""

    source: int
    start: int
    end: int


class AnswerView(BaseModel):
    id: uuid.UUID
    engine: str
    week: str
    question: str
    status: ResultStatus
    asked_at: datetime | None
    model: str | None
    answer: str | None
    # Set when the text was removed because it may not be kept for long. The rest stays.
    answer_deleted_at: datetime | None
    citation_marks: list[CitationMark]
    # False when the engine answered from memory. None if it did not say.
    searched_web: bool | None
    error: str | None
    # None when there is no answer, which is not the same as not mentioned.
    brand_mentioned: bool | None
    brand_position: int | None
    # None when it could not be judged, "none" when the brand is not mentioned.
    brand_sentiment: Sentiment | None
    competitors: list[CompetitorMention] | None
    sources: list[SourceView]


class AnswerPage(BaseModel):
    items: list[AnswerView]
    total: int
    page: int
    page_size: int


@router.get("/answers")
def list_answers(
    access: CanView,
    engine: EngineName,
    week: Week,
    status: ResultStatus | None = None,
    brand_mentioned: bool | None = None,
    page: Page = 1,
    page_size: PageSize = 25,
) -> AnswerPage:
    """One engine's answers in one week. `brand_mentioned=false` shows where it is absent."""
    query = (
        select(VisibilityResult)
        .join(VisibilityRun, VisibilityRun.id == VisibilityResult.run_id)
        .where(VisibilityRun.week == week, VisibilityResult.engine == engine)
    )
    if status is not None:
        query = query.where(VisibilityResult.status == status)
    if brand_mentioned is not None:
        query = query.where(VisibilityResult.brand_mentioned.is_(brand_mentioned))
    total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
    results = access.session.scalars(
        query.order_by(VisibilityResult.question_key)
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    sources: dict[uuid.UUID, list[SourceView]] = {result.id: [] for result in results}
    for citation in access.session.scalars(
        select(Citation).where(Citation.result_id.in_(sources)).order_by(Citation.position)
    ):
        sources[citation.result_id].append(SourceView.model_validate(citation))
    return AnswerPage(
        items=[
            AnswerView(
                id=result.id,
                engine=result.engine,
                week=week,
                question=result.question,
                status=ResultStatus(result.status),
                asked_at=result.asked_at,
                model=result.model,
                answer=result.answer,
                answer_deleted_at=result.answer_deleted_at,
                citation_marks=[
                    CitationMark.model_validate(mark) for mark in result.citation_marks or []
                ],
                searched_web=result.searched_web,
                error=result.error,
                brand_mentioned=result.brand_mentioned,
                brand_position=result.brand_position,
                brand_sentiment=None
                if result.brand_sentiment is None
                else Sentiment(result.brand_sentiment),
                competitors=None
                if result.competitors is None
                else [CompetitorMention.model_validate(item) for item in result.competitors],
                sources=sources[result.id],
            )
            for result in results
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


class CitedSource(SourceView):
    # How many of this week's answers cite it.
    answers: int
    # The first week in which this engine cited it. The same as `week` for a new source.
    first_week: str


class CitedSourcePage(BaseModel):
    items: list[CitedSource]
    total: int
    page: int
    page_size: int


@router.get("/sources")
def list_sources(
    access: CanView,
    engine: EngineName,
    week: Week,
    new: bool | None = None,
    threads: bool | None = None,
    page: Page = 1,
    page_size: PageSize = 25,
) -> CitedSourcePage:
    """What one engine cited in one week, most cited first.

    `new=true` shows sources it had not cited before, `threads=true` only discussions.
    """
    in_week = func.count().filter(VisibilityRun.week == week)
    first_week = func.min(VisibilityRun.week)
    query = (
        select(
            Citation.url,
            func.min(Citation.domain).label("domain"),
            func.bool_or(Citation.own_site).label("own_site"),
            func.min(Citation.thread_platform).label("thread_platform"),
            func.min(Citation.thread_external_id).label("thread_external_id"),
            func.min(Citation.community).label("community"),
            in_week.label("answers"),
            first_week.label("first_week"),
        )
        .join(VisibilityResult, VisibilityResult.id == Citation.result_id)
        .join(VisibilityRun, VisibilityRun.id == VisibilityResult.run_id)
        .where(VisibilityResult.engine == engine, VisibilityRun.week <= week)
        .group_by(Citation.url)
        .having(in_week > 0)
    )
    if new is not None:
        query = query.having(first_week == week if new else first_week < week)
    if threads is not None:
        found = Citation.thread_external_id
        query = query.where(found.is_not(None) if threads else found.is_(None))
    total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
    rows = access.session.execute(
        query.order_by(in_week.desc(), Citation.url).limit(page_size).offset((page - 1) * page_size)
    )
    return CitedSourcePage(
        items=[CitedSource.model_validate(row) for row in rows],
        total=total,
        page=page,
        page_size=page_size,
    )
