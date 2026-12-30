"""Adding, following, indexing again and removing knowledge sources."""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Any

import structlog
from fastapi import Depends, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import ColumnElement, Row, Select, and_, exists, false, func, select
from sqlalchemy.orm import aliased
from starlette.requests import ClientDisconnect

from reach_copilot.audit.actions import Action, KnowledgeSourceChanged, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.knowledge.errors import FileError
from reach_copilot.knowledge.file_types import detect_type
from reach_copilot.knowledge.indexing import send_to_index
from reach_copilot.knowledge.limits import MAX_FILE_BYTES, MEGABYTE
from reach_copilot.knowledge.models import (
    Category,
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeVersion,
    SourceKind,
    Status,
)
from reach_copilot.knowledge.search import find_passages
from reach_copilot.knowledge.sources import (
    add_sources,
    content_key,
    lock_source,
    new_attempt,
    safe_file_name,
)
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.build import FakeInProductionError, build_embeddings
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.embeddings import EmbeddingProvider
from reach_copilot.usage.metered import metered_embeddings
from reach_copilot.website.links import page_key
from reach_copilot.website.reader import start_urls
from reach_copilot.website.results import FetchError

log = structlog.get_logger(__name__)

router = organization_router("/knowledge/sources", tags=["knowledge"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanManage = Annotated[Access, allow(Permission.MANAGE_KNOWLEDGE)]

# Adding and re-indexing pay for embeddings. A request that adds 20 web pages counts once.
indexing_limit = paid_limit("knowledge-indexing", 200, Permission.MANAGE_KNOWLEDGE)
search_limit = paid_limit("knowledge-search", 120, Permission.VIEW_WORK)

MAX_PASTED_CHARACTERS = 200_000
MAX_PAGES_AT_ONCE = 20
MAX_TRIAL_QUESTION = 1_000

Ready = aliased(KnowledgeVersion)
Attempt = aliased(KnowledgeVersion)


class SourceProblem(BaseModel):
    code: str
    message: str


class SourceView(BaseModel):
    id: uuid.UUID
    kind: SourceKind
    category: Category
    name: str
    url: str | None
    size_bytes: int | None  # empty for web pages
    created_at: datetime
    # Of the newest indexing. If one fails, the last good version stays in use.
    status: Status
    error: SourceProblem | None
    # Empty if it was never indexed, so drafts cannot use it yet.
    last_indexed_at: datetime | None
    chunk_count: int
    # Indexed with an older embedding model, so drafts cannot find it.
    needs_reindex: bool


class SourcePage(BaseModel):
    items: list[SourceView]
    total: int
    page: int
    page_size: int


class NewText(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00-\x1f\x7f]+$"
        ),
    ]
    text: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_PASTED_CHARACTERS),
    ]
    category: Category = Category.INTERNAL


class NewWebPages(BaseModel):
    model_config = ConfigDict(extra="forbid")

    urls: Annotated[list[str], Field(min_length=1, max_length=MAX_PAGES_AT_ONCE)]


class AddedPages(BaseModel):
    added: list[SourceView]
    # How many were already sources, or sent twice.
    already_present: int


class PassageView(BaseModel):
    """Untrusted text, as it was read from the source."""

    heading: str | None
    page: int | None  # for PDFs, counted from 1
    text: str


class PassagePage(BaseModel):
    items: list[PassageView]
    total: int
    page: int
    page_size: int


class FoundPassage(PassageView):
    source_id: uuid.UUID
    source_name: str
    url: str | None


class TrialSearch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TRIAL_QUESTION),
    ]


class FoundPassages(BaseModel):
    passages: list[FoundPassage]


@router.get("")
def list_sources(
    access: CanView,
    request: Request,
    status: Status | None = None,
    kind: SourceKind | None = None,
    search: Annotated[str | None, Query(max_length=200)] = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 50,
) -> SourcePage:
    """Newest first. `search` looks in names and page addresses."""
    filters: list[ColumnElement[bool]] = []
    if status:
        filters.append(func.coalesce(Attempt.status, Ready.status) == status)
    if kind:
        filters.append(KnowledgeSource.kind == kind)
    if search and search.strip():
        words = search.replace("\0", "").strip()
        filters.append(
            KnowledgeSource.name.icontains(words, autoescape=True)
            | KnowledgeSource.url.icontains(words, autoescape=True)
        )
    query = view_query(request).where(*filters)
    total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
    rows = access.session.execute(
        query.order_by(KnowledgeSource.created_at.desc(), KnowledgeSource.id)
        .limit(page_size)
        .offset((page - 1) * page_size)
    )
    return SourcePage(
        items=[source_view(row) for row in rows], total=total, page=page, page_size=page_size
    )


async def uploaded_file(request: Request, access: CanManage) -> bytes:
    """Read the body, stopping as soon as it is too large."""
    # A slow upload must not hold on to a database connection.
    await run_in_threadpool(access.session.commit)
    announced = request.headers.get("content-length", "")
    if announced.isdigit() and int(announced) > MAX_FILE_BYTES:
        raise file_too_large()
    data = bytearray()
    try:
        async for part in request.stream():
            data += part
            if len(data) > MAX_FILE_BYTES:
                raise file_too_large()
    except ClientDisconnect as error:
        raise ApiError(400, "upload_interrupted", "The upload was interrupted.") from error
    return bytes(data)


def file_too_large() -> ApiError:
    return ApiError(
        413,
        "too_large",
        f"This file is larger than {MAX_FILE_BYTES // MEGABYTE} MB. Split it into smaller files.",
    )


@router.post(
    "/files",
    status_code=201,
    dependencies=[indexing_limit],
    # uploaded_file sets the real limit, with a message about the file. This one only has to
    # be larger, so that it does not answer first.
    max_body_size=1024 * MEGABYTE,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/octet-stream": {"schema": {"format": "binary"}}},
        }
    },
)
def upload_file(
    access: CanManage,
    request: Request,
    data: Annotated[bytes, Depends(uploaded_file)],
    file_name: Annotated[str, Query(min_length=1, max_length=1000)],
    category: Category = Category.PRODUCT_DOCS,
) -> SourceView:
    """Send one file as the request body, and its name in the address."""
    name = safe_file_name(file_name)
    if not data.strip():
        raise ApiError(422, "no_readable_text", "This file is empty.")
    try:
        detect_type(data, name)
    except FileError as error:
        raise ApiError(422, error.code, str(error)) from error
    source = KnowledgeSource(
        kind=SourceKind.FILE,
        category=category,
        name=name,
        content_key=content_key(SourceKind.FILE, data),
        original=data,
        size_bytes=len(data),
    )
    return add_one(access, request, source)


@router.post("/text", status_code=201, dependencies=[indexing_limit])
def add_text(body: NewText, access: CanManage, request: Request) -> SourceView:
    data = body.text.encode()
    source = KnowledgeSource(
        kind=SourceKind.TEXT,
        category=body.category,
        name=body.name,
        content_key=content_key(SourceKind.TEXT, data),
        original=data,
        size_bytes=len(data),
    )
    return add_one(access, request, source)


@router.post("/web-pages", status_code=201, dependencies=[indexing_limit])
def add_web_pages(body: NewWebPages, access: CanManage, request: Request) -> AddedPages:
    """Each page is one source. Nothing is added if any address is not valid."""
    pages = []
    for position, address in enumerate(body.urls):
        try:
            url = start_urls(address)[0]
        except FetchError as error:
            problem = {
                "type": "value_error",
                "loc": ("body", "urls", position),
                "msg": error.message,
                "input": address,
            }
            raise RequestValidationError([problem]) from None
        pages.append(
            KnowledgeSource(
                kind=SourceKind.WEB_PAGE,
                category=Category.WEBSITE,
                name=str(url),
                url=str(url),
                content_key=content_key(SourceKind.WEB_PAGE, page_key(url).encode()),
            )
        )
    added = add_and_index(access, request, pages)
    return AddedPages(added=added, already_present=len(pages) - len(added))


@router.post("/search", dependencies=[search_limit])
def try_search(body: TrialSearch, access: CanView, request: Request) -> FoundPassages:
    """What a draft about this question would be given, best first. Saves nothing."""
    provider = embeddings_in_use(request)
    if provider is None:
        raise search_unavailable()
    embeddings = metered_embeddings(access.session, provider)
    access.session.commit()  # Hold no database connection while waiting for the vector.
    try:
        found = find_passages(access.session, embeddings, body.question)
    except ProviderError as error:
        raise search_unavailable() from error
    return FoundPassages(
        passages=[
            FoundPassage(
                source_id=passage.source_id,
                source_name=passage.source_name,
                url=passage.url,
                heading=passage.heading,
                page=passage.page,
                text=passage.text,
            )
            for passage in found
        ]
    )


@router.get("/{source_id}")
def get_source(source_id: uuid.UUID, access: CanView, request: Request) -> SourceView:
    return find_view(access, request, source_id)


@router.get("/{source_id}/passages")
def list_passages(
    source_id: uuid.UUID,
    access: CanView,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> PassagePage:
    """What was read from the source, in its order. Empty until it was indexed once."""
    if access.session.get(KnowledgeSource, source_id) is None:
        raise not_found()
    of_source = (
        select(KnowledgeChunk)
        .join(KnowledgeVersion, KnowledgeVersion.id == KnowledgeChunk.version_id)
        .where(KnowledgeVersion.source_id == source_id)
    )
    total = access.session.scalar(select(func.count()).select_from(of_source.subquery())) or 0
    chunks = access.session.scalars(
        of_source.order_by(KnowledgeChunk.position).limit(page_size).offset((page - 1) * page_size)
    )
    return PassagePage(
        items=[PassageView(heading=c.heading, page=c.page, text=c.text) for c in chunks],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.post("/{source_id}/reindex", status_code=202, dependencies=[indexing_limit])
def reindex_source(source_id: uuid.UUID, access: CanManage, request: Request) -> SourceView:
    """Read it again. Drafts keep using the last good version until this succeeds.

    Does nothing if the source is already being indexed.
    """
    if lock_source(access.session, source_id) is None:
        raise not_found()
    version = new_attempt(access.session, source_id)
    version_ids = [version.id] if version else []
    access.session.commit()
    send_to_index(access.session, request.app.state.broker, access.organization_id, version_ids)
    return find_view(access, request, source_id)


@router.delete("/{source_id}", status_code=204)
def delete_source(source_id: uuid.UUID, access: CanManage) -> None:
    """Removes the file or text, every version and every chunk."""
    source = lock_source(access.session, source_id)
    if source is None:
        raise not_found()
    access.session.delete(source)
    record_change(access, Action.KNOWLEDGE_SOURCE_REMOVED, source)
    access.session.commit()


def not_found() -> ApiError:
    return ApiError(404, "not_found", "This source was not found.")


def add_one(access: Access, request: Request, source: KnowledgeSource) -> SourceView:
    added = add_and_index(access, request, [source])
    if not added:
        raise ApiError(409, "already_exists", "This is already in your knowledge base.")
    return added[0]


def add_and_index(
    access: Access, request: Request, sources: Sequence[KnowledgeSource]
) -> list[SourceView]:
    session = access.session
    versions = add_sources(session, request.app.state.settings, sources)
    version_ids = [version.id for version in versions]
    source_ids = [version.source_id for version in versions]
    for source in sources:
        if source.id in source_ids:
            record_change(access, Action.KNOWLEDGE_SOURCE_ADDED, source)
    session.commit()
    send_to_index(session, request.app.state.broker, access.organization_id, version_ids)
    rows = session.execute(view_query(request).where(KnowledgeSource.id.in_(source_ids)))
    views = {row[0].id: source_view(row) for row in rows}
    return [views[source_id] for source_id in source_ids if source_id in views]


def record_change(access: Access, action: Action, source: KnowledgeSource) -> None:
    target = Target(TargetType.KNOWLEDGE_SOURCE, source.id)
    record(access, action, target, KnowledgeSourceChanged(kind=source.kind))


def find_view(access: Access, request: Request, source_id: uuid.UUID) -> SourceView:
    row = access.session.execute(
        view_query(request).where(KnowledgeSource.id == source_id)
    ).one_or_none()
    if row is None:
        raise not_found()
    return source_view(row)


def embeddings_in_use(request: Request) -> EmbeddingProvider | None:
    """None in production until a real service is set up. People can still see their sources."""
    try:
        return build_embeddings(request.app.state.settings)
    except FakeInProductionError as error:
        log.error("embeddings_not_set_up", reason=str(error))
        return None


def search_unavailable() -> ApiError:
    return ApiError(503, "search_unavailable", "The search is not available. Try again later.")


def view_query(request: Request) -> Select[Any]:
    provider = embeddings_in_use(request)
    chunk_count = (
        select(func.count(KnowledgeChunk.id))
        .where(KnowledgeChunk.version_id == Ready.id)
        .scalar_subquery()
    )
    # Without a service there is nothing to index again with.
    outdated = exists().where(
        KnowledgeChunk.version_id == Ready.id,
        KnowledgeChunk.embedding_model != provider.model if provider else false(),
    )
    return (
        select(
            KnowledgeSource,
            Ready.indexed_at,
            func.coalesce(Attempt.status, Ready.status).label("status"),
            Attempt.error_code,
            Attempt.error_message,
            chunk_count.label("chunk_count"),
            outdated.label("needs_reindex"),
        )
        .outerjoin(Ready, and_(Ready.source_id == KnowledgeSource.id, Ready.status == Status.READY))
        .outerjoin(
            Attempt, and_(Attempt.source_id == KnowledgeSource.id, Attempt.status != Status.READY)
        )
    )


def source_view(row: Row[Any]) -> SourceView:
    source, indexed_at, status, error_code, error_message, chunk_count, needs_reindex = row
    return SourceView(
        id=source.id,
        kind=source.kind,
        category=source.category,
        name=source.name,
        url=source.url,
        size_bytes=source.size_bytes,
        created_at=source.created_at,
        status=status,
        error=SourceProblem(code=error_code, message=error_message) if error_code else None,
        last_indexed_at=indexed_at,
        chunk_count=chunk_count,
        needs_reindex=needs_reindex,
    )
