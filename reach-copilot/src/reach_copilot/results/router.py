"""Endpoints for visits and leads, and for tagged links."""

import uuid
from datetime import date
from typing import Annotated

from fastapi import Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.requests import ClientDisconnect

from reach_copilot.audit.actions import (
    Action,
    ResultCorrected,
    ResultRecorded,
    ResultsImported,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results import links
from reach_copilot.results.csv_file import TEMPLATE, read_csv
from reach_copilot.results.importing import ImportPlan, amount_added, plan_import
from reach_copilot.results.models import Evidence, Label, Metric, ReplyResult, Source
from reach_copilot.results.service import check_number
from reach_copilot.results.totals import totals_of
from reach_copilot.threads.service import find_thread
from reach_copilot.website.results import FetchError

router = organization_router("/results", tags=["results"])
links_router = organization_router("/threads/{thread_id}/tagged-link", tags=["results"])

CanView = Annotated[Access, allow(Permission.VIEW_ANALYTICS)]
# Results belong to what a Publisher keeps up to date after posting.
CanRecord = Annotated[Access, allow(Permission.PUBLISH_REPLIES)]
CanWrite = Annotated[Access, allow(Permission.EDIT_DRAFTS)]


class ResultFields(BaseModel):
    # Refuses anything else, such as a lead's name or email address.
    model_config = ConfigDict(extra="forbid")

    metric: Metric
    # Null for leads that cannot be credited to a reply.
    published_reply_id: uuid.UUID | None
    happened_on: date
    # The upper limit is checked with a message in plain words.
    amount: Annotated[int, Field(ge=1, le=2**31 - 1)]
    evidence: Evidence


class ResultView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    metric: Metric
    published_reply_id: uuid.UUID | None
    happened_on: date
    amount: int
    source: Source
    evidence: Evidence
    label: Label


class TotalView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    metric: Metric
    label: Label
    amount: int


class ResultsPage(BaseModel):
    # One for each metric and label that has a number. Never add labels together.
    totals: list[TotalView]
    # The utm_campaign that a tagged link of this reply carries. Null without a reply.
    campaign: str | None
    items: list[ResultView]
    total: int
    page: int
    page_size: int


class ImportLine(BaseModel):
    line: int
    metric: Metric
    happened_on: date
    amount: int
    evidence: Evidence
    label: Label
    # Null for leads without a known reply.
    published_reply_id: uuid.UUID | None
    thread_title: str | None


class LineProblem(BaseModel):
    line: int
    message: str


class ImportPreview(BaseModel):
    # Send it back to import exactly this.
    preview: str
    to_add: list[ImportLine]
    # Lines whose number is recorded already. They add nothing.
    already_recorded: int
    problems: list[LineProblem]
    # Columns that were not read, by name.
    ignored_columns: list[str]


class Imported(BaseModel):
    added: int
    already_recorded: int
    left_out: int


class LinkOffer(BaseModel):
    allowed: bool
    # Why not, if it is not allowed.
    reason: str | None
    # What the community asks of links, in words. Nothing checks these.
    conditions: list[str]
    # Links may lead to this site and the ones below it.
    website: str | None
    campaign: str


class LinkedPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_url: Annotated[str, Field(min_length=1, max_length=2000)]


class TaggedLink(BaseModel):
    url: str


# Recorded by hand


@router.get("")
def list_results(
    access: CanView,
    published_reply_id: uuid.UUID | None = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> ResultsPage:
    """The numbers of one published reply, newest day first. Without a reply: uncredited leads."""
    session = access.session
    reply = find_reply(session, published_reply_id)
    of_reply = ReplyResult.published_reply_id.is_not_distinct_from(published_reply_id)
    items = session.scalars(
        select(ReplyResult)
        .where(of_reply)
        .order_by(ReplyResult.happened_on.desc(), ReplyResult.metric.desc(), ReplyResult.id)
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    return ResultsPage(
        totals=[TotalView.model_validate(one) for one in totals_of(session, published_reply_id)],
        campaign=links.campaign_tag(reply.platform, reply.thread_external_id) if reply else None,
        items=[ResultView.model_validate(item) for item in items],
        total=session.scalar(select(func.count(ReplyResult.id)).where(of_reply)) or 0,
        page=page,
        page_size=page_size,
    )


@router.post("", status_code=201)
def add_result(body: ResultFields, access: CanRecord) -> ResultView:
    check(access.session, body)
    result = ReplyResult(**body.model_dump(), source=Source.BY_HAND)
    access.session.add(result)
    save(access.session)
    target = Target(TargetType.REPLY_RESULT, result.id)
    record(access, Action.RESULT_ADDED, target, details_of(result))
    access.session.commit()
    return ResultView.model_validate(result)


@router.put("/{result_id}")
def correct_result(result_id: uuid.UUID, body: ResultFields, access: CanRecord) -> ResultView:
    """Replace a number. From then on it counts as entered by hand."""
    result = find_result(access.session, result_id)
    check(access.session, body)
    old = details_of(result)
    if ResultRecorded(**body.model_dump()) == old:
        return ResultView.model_validate(result)
    for name, value in body.model_dump().items():
        setattr(result, name, value)
    result.source = Source.BY_HAND
    save(access.session)
    target = Target(TargetType.REPLY_RESULT, result.id)
    details = ResultCorrected(old=old, new=details_of(result))
    record(access, Action.RESULT_CORRECTED, target, details)
    access.session.commit()
    return ResultView.model_validate(result)


@router.delete("/{result_id}", status_code=204)
def remove_result(result_id: uuid.UUID, access: CanRecord) -> None:
    result = find_result(access.session, result_id)
    target = Target(TargetType.REPLY_RESULT, result.id)
    record(access, Action.RESULT_REMOVED, target, details_of(result))
    access.session.delete(result)
    access.session.commit()


# From a CSV file


async def uploaded_csv(request: Request, access: CanRecord) -> bytes:
    """The file is the request's body. The app's limit of 1 MB applies."""
    # A slow upload must not hold on to a database connection.
    await run_in_threadpool(access.session.commit)
    try:
        return await request.body()
    except ClientDisconnect as error:
        raise ApiError(400, "upload_interrupted", "The upload was interrupted.") from error


UploadedCsv = Annotated[bytes, Depends(uploaded_csv)]
CSV_BODY = {
    "requestBody": {
        "required": True,
        "content": {"application/octet-stream": {"schema": {"format": "binary"}}},
    }
}


@router.get("/import/template")
def download_template(access: CanRecord) -> Response:
    return Response(
        TEMPLATE,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="visits-and-leads.csv"'},
    )


@router.post("/import/preview", openapi_extra=CSV_BODY)
def preview_import(access: CanRecord, data: UploadedCsv) -> ImportPreview:
    """What importing this file would add, and what is wrong with it. Saves nothing."""
    file = read_csv(data)
    plan = plan_import(access.session, file)
    return ImportPreview(
        preview=plan.fingerprint,
        to_add=[
            ImportLine(
                line=new.line,
                metric=Metric(new.result.metric),
                happened_on=new.result.happened_on,
                amount=new.result.amount,
                evidence=Evidence(new.result.evidence),
                label=new.result.label,
                published_reply_id=new.result.published_reply_id,
                thread_title=new.reply.thread_title if new.reply else None,
            )
            for new in plan.to_add
        ],
        already_recorded=plan.already_recorded,
        problems=[LineProblem(line=line, message=text) for line, text in plan.problems.items()],
        ignored_columns=file.ignored_columns,
    )


@router.post("/import", openapi_extra=CSV_BODY)
def import_results(
    access: CanRecord,
    data: UploadedCsv,
    preview: Annotated[str, Query(max_length=64)],
) -> Imported:
    """Add what the preview showed. Wrong lines are left out."""
    session = access.session
    plan = plan_import(session, read_csv(data))
    if plan.fingerprint != preview:
        raise import_changed()
    if plan.to_add:
        session.add_all(new.result for new in plan.to_add)
        try:
            session.flush()
        except IntegrityError:
            # Someone else added one of these numbers just now.
            raise import_changed() from None
        record_import(access, plan)
    session.commit()
    return Imported(
        added=len(plan.to_add),
        already_recorded=plan.already_recorded,
        left_out=len(plan.problems),
    )


def record_import(access: Access, plan: ImportPlan) -> None:
    record(
        access,
        Action.RESULTS_IMPORTED,
        Target(TargetType.ORGANIZATION, access.organization_id),
        ResultsImported(
            lines=len(plan.to_add),
            visits=amount_added(plan, Metric.VISITS),
            leads=amount_added(plan, Metric.LEADS),
        ),
    )


def import_changed() -> ApiError:
    return ApiError(
        409,
        "import_changed",
        "The recorded numbers changed since this preview. Check the file again.",
    )


# Tagged links


@links_router.get("")
def read_link_offer(thread_id: uuid.UUID, access: CanWrite) -> LinkOffer:
    session = access.session
    thread = find_thread(session, thread_id)
    reason = links.why_no_link(session, thread)
    return LinkOffer(
        allowed=reason is None,
        reason=reason,
        conditions=links.link_conditions(session, thread) if reason is None else [],
        website=links.own_site(session),
        campaign=links.campaign_tag(thread.platform, thread.external_id),
    )


@links_router.post("")
def build_link(thread_id: uuid.UUID, body: LinkedPage, access: CanWrite) -> TaggedLink:
    """Add campaign tags to a page of the organization's own site. Nothing is saved or visited."""
    session = access.session
    thread = find_thread(session, thread_id)
    site = links.own_site(session)
    if (reason := links.why_no_link(session, thread)) or site is None:
        raise ApiError(409, "link_not_allowed", reason or "Add your website first.")
    tag = links.campaign_tag(thread.platform, thread.external_id)
    try:
        url = links.tagged_link(body.page_url, site, thread.platform, tag)
    except FetchError as error:
        raise ApiError(422, "invalid_page", error.message) from None
    if url is None:
        raise ApiError(422, "invalid_page", f"Link to a page on {site}.")
    return TaggedLink(url=url)


# Helpers


def find_reply(session: Session, reply_id: uuid.UUID | None) -> PublishedReply | None:
    if reply_id is None:
        return None
    reply = session.get(PublishedReply, reply_id)
    if reply is None:
        raise ApiError(404, "not_found", "This published reply was not found.")
    return reply


def find_result(session: Session, result_id: uuid.UUID) -> ReplyResult:
    result = session.get(ReplyResult, result_id, with_for_update=True)
    if result is None:
        raise ApiError(404, "not_found", "This number was not found. Someone may have removed it.")
    return result


def check(session: Session, body: ResultFields) -> None:
    reply = find_reply(session, body.published_reply_id)
    check_number(body.metric, reply, body.happened_on, body.amount, body.evidence)


def save(session: Session) -> None:
    try:
        session.flush()
    except IntegrityError:
        raise ApiError(
            409,
            "already_recorded",
            "A number with this evidence is already recorded for that day. Correct that one.",
        ) from None


def details_of(result: ReplyResult) -> ResultRecorded:
    return ResultRecorded(
        metric=Metric(result.metric),
        published_reply_id=result.published_reply_id,
        happened_on=result.happened_on,
        amount=result.amount,
        evidence=Evidence(result.evidence),
    )
