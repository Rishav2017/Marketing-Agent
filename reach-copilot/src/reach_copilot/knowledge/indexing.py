"""The background job that reads a source, splits it, and saves its chunks with vectors.

Safe to repeat: only the version's own row decides whether there is work left, and all chunks
are saved in the transaction that marks it ready. No database connection is held while a
source is read or embedded.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

import structlog
from dramatiq import Broker
from dramatiq.errors import BrokerError
from redis.exceptions import RedisError
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from reach_copilot.jobs.job import organization_job
from reach_copilot.knowledge.chunks import Chunk
from reach_copilot.knowledge.isolation import ReadSource, SourceError, read_source
from reach_copilot.knowledge.models import (
    DIMENSION,
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeVersion,
    SourceKind,
    Status,
)
from reach_copilot.knowledge.sources import lock_knowledge, lock_source
from reach_copilot.notifications.kinds import Kind, KnowledgeFailed
from reach_copilot.notifications.notify import notify
from reach_copilot.notifications.outages import tell_if_down
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.build import build_embeddings
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.embeddings import EmbeddingProvider
from reach_copilot.providers.services import Service
from reach_copilot.settings import Settings
from reach_copilot.usage.metered import metered_embeddings

log = structlog.get_logger(__name__)

MAX_ATTEMPTS = 4
TIME_LIMIT_SECONDS = 15 * 60
BATCH_SIZE = 64  # texts for each request to the embedding service
UNFINISHED = (Status.QUEUED, Status.PROCESSING)
INTERRUPTED = SourceError(
    "interrupted", "Something went wrong on our side while indexing this. Try indexing it again."
)


@dataclass(frozen=True)
class Claim:
    source_id: uuid.UUID
    kind: str
    name: str
    data: bytes


def send_to_index(
    session: Session, broker: Broker, organization_id: uuid.UUID, version_ids: Iterable[uuid.UUID]
) -> None:
    """Call after committing. If the queue is down, the versions show as failed."""
    for version_id in version_ids:
        try:
            index_version.send(broker, organization_id, str(version_id))
        except (RedisError, BrokerError):
            log.exception("indexing_not_sent", version_id=str(version_id))
            fail(session, version_id, INTERRUPTED)


@organization_job(max_retries=MAX_ATTEMPTS - 1, time_limit_seconds=TIME_LIMIT_SECONDS)
def index_version(session: Session, version_id: str) -> None:
    version = uuid.UUID(version_id)
    claim = claim_version(session, version)
    if claim is None:
        return
    try:
        settings = Settings()
        embeddings = metered_embeddings(session, build_embeddings(settings))
        source = read_source(claim.kind, claim.name, claim.data)
        vectors = embed(embeddings, source.chunks)
        save(session, claim, version, source, vectors, embeddings.model, settings)
    except SourceError as reason:
        session.rollback()
        fail(session, version, reason)
        log.info("source_not_indexed", version_id=version_id, code=reason.code)
    except BaseException as error:
        session.rollback()
        wait_for_retry(session, version, error)
        raise


def claim_version(session: Session, version_id: uuid.UUID) -> Claim | None:
    version = find_unfinished(session, version_id)
    if version is None:
        return None
    if version.attempts >= MAX_ATTEMPTS:  # its workers died each time
        fail(session, version_id, INTERRUPTED)
        return None
    version.status = Status.PROCESSING
    version.attempts += 1
    source = session.get_one(KnowledgeSource, version.source_id)
    is_page = source.kind == SourceKind.WEB_PAGE
    name = (source.url or "") if is_page else source.name
    claim = Claim(source.id, source.kind, name, source.original or b"")
    session.commit()
    return claim


def find_unfinished(session: Session, version_id: uuid.UUID) -> KnowledgeVersion | None:
    """The locked version, or None if it is finished, replaced or deleted."""
    return session.scalar(
        select(KnowledgeVersion)
        .where(KnowledgeVersion.id == version_id, KnowledgeVersion.status.in_(UNFINISHED))
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def embed(embeddings: EmbeddingProvider, chunks: Sequence[Chunk]) -> list[list[float]]:
    texts = [searchable_text(chunk) for chunk in chunks]
    vectors: list[list[float]] = []
    for start in range(0, len(texts), BATCH_SIZE):
        vectors += embeddings.embed(texts[start : start + BATCH_SIZE])
    if len(vectors) != len(texts) or any(len(vector) != DIMENSION for vector in vectors):
        raise RuntimeError(f"{embeddings.model} did not return one {DIMENSION}-long vector a text")
    return vectors


def searchable_text(chunk: Chunk) -> str:
    """Later chunks of a long section do not repeat its heading, but it says what they are about."""
    if chunk.heading is None or chunk.text.startswith(chunk.heading):
        return chunk.text
    return f"{chunk.heading}\n\n{chunk.text}"


def save(
    session: Session,
    claim: Claim,
    version_id: uuid.UUID,
    read: ReadSource,
    vectors: Sequence[Sequence[float]],
    model: str,
    settings: Settings,
) -> None:
    """Replace the old chunks in one transaction. Searches see all of the old or all of the new."""
    lock_knowledge(session)
    source = lock_source(session, claim.source_id)
    version = find_unfinished(session, version_id)
    if source is None or version is None:
        session.rollback()
        log.info("indexing_discarded", version_id=str(version_id))
        return
    others = session.scalar(
        select(func.count(KnowledgeChunk.id))
        .join(KnowledgeVersion, KnowledgeVersion.id == KnowledgeChunk.version_id)
        .where(KnowledgeVersion.source_id != source.id)
    )
    if (others or 0) + len(read.chunks) > settings.knowledge_max_chunks:
        raise SourceError(
            "limit_reached", "Your knowledge base is full. Remove some sources, then try again."
        )
    session.execute(
        delete(KnowledgeVersion).where(
            KnowledgeVersion.source_id == source.id, KnowledgeVersion.status == Status.READY
        )
    )
    version.status = Status.READY
    version.indexed_at = func.now()
    if read.title:
        source.name = read.title
    session.add_all(
        KnowledgeChunk(
            version_id=version.id,
            position=chunk.order,
            heading=chunk.heading,
            page=chunk.page,
            text=chunk.text,
            embedding_model=model,
            embedding=vector,
        )
        for chunk, vector in zip(read.chunks, vectors, strict=True)
    )
    session.commit()
    log.info("source_indexed", version_id=str(version_id), chunks=len(read.chunks))


def fail(session: Session, version_id: uuid.UUID, reason: SourceError) -> None:
    """For good: it is not tried again by itself. Commits."""
    source_id = session.scalar(
        update(KnowledgeVersion)
        .where(KnowledgeVersion.id == version_id, KnowledgeVersion.status.in_(UNFINISHED))
        .values(status=Status.FAILED, error_code=reason.code, error_message=reason.message)
        .returning(KnowledgeVersion.source_id)
    )
    if source_id is not None:
        source = session.get_one(KnowledgeSource, source_id)
        notify(
            session,
            Kind.KNOWLEDGE_FAILED,
            Permission.MANAGE_KNOWLEDGE,
            KnowledgeFailed(source_id=source_id, name=source.name),
            dedupe_key=str(version_id),
        )
    session.commit()


def wait_for_retry(session: Session, version_id: uuid.UUID, error: BaseException) -> None:
    version = find_unfinished(session, version_id)
    if version and version.attempts < MAX_ATTEMPTS:
        version.status = Status.QUEUED
        session.commit()
    else:
        if version and isinstance(error, ProviderError):
            tell_if_down(session, Service.EMBEDDINGS, error)
        fail(session, version_id, INTERRUPTED)
