"""Adding sources and starting their indexing. These functions never commit."""

import hashlib
import re
import unicodedata
import uuid
from collections.abc import Sequence
from datetime import timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.knowledge.limits import MEGABYTE
from reach_copilot.knowledge.models import KnowledgeSource, KnowledgeVersion, SourceKind, Status
from reach_copilot.models import Organization
from reach_copilot.settings import Settings
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.meters import Meter, standing

MAX_NAME_LENGTH = 200
# Longer than any attempt with its waits. After this its message must have been lost.
STALE_AFTER = timedelta(minutes=30)


def safe_file_name(name: str) -> str:
    """Only for showing and for its ending. It is never used as a path."""
    name = re.split(r"[/\\]", unicodedata.normalize("NFC", name))[-1]
    # Control characters, and marks that can make "fdp.exe" look like "exe.pdf".
    name = "".join(
        " " if letter.isspace() else letter
        for letter in name
        if letter.isspace() or not unicodedata.category(letter).startswith("C")
    )
    name = " ".join(name.split())
    if len(name) > MAX_NAME_LENGTH:
        stem, dot, ending = name.rpartition(".")
        ending = (dot + ending)[:20]
        name = stem[: MAX_NAME_LENGTH - len(ending)] + ending
    return name


def content_key(kind: SourceKind, content: bytes) -> str:
    return hashlib.sha256(kind.encode() + b"\0" + content).hexdigest()


def lock_knowledge(session: Session) -> None:
    """Let one change at a time count against an organization's limits, until it commits."""
    session.execute(select(Organization.id).with_for_update(key_share=True))


@standing(Meter.KNOWLEDGE_BYTES)
def stored_bytes(session: Session) -> int:
    return session.scalar(select(func.sum(KnowledgeSource.size_bytes))) or 0


def add_sources(
    session: Session, settings: Settings, sources: Sequence[KnowledgeSource]
) -> list[KnowledgeVersion]:
    """Save the sources that are not there yet, each with a version to index."""
    lock_knowledge(session)
    new = {source.content_key: source for source in sources}
    present = session.scalars(
        select(KnowledgeSource.content_key).where(KnowledgeSource.content_key.in_(new))
    )
    for key in present:
        del new[key]
    if not new:
        return []

    count, stored = session.execute(
        select(func.count(KnowledgeSource.id), func.sum(KnowledgeSource.size_bytes))
    ).one()
    if count + len(new) > settings.knowledge_max_sources:
        raise ApiError(
            409, "limit_reached", f"You can have at most {settings.knowledge_max_sources} sources."
        )
    added_bytes = sum(source.size_bytes or 0 for source in new.values())
    if (stored or 0) + added_bytes > settings.knowledge_max_megabytes * MEGABYTE:
        raise ApiError(
            409,
            "limit_reached",
            f"Your files can take up at most {settings.knowledge_max_megabytes} MB. "
            "Remove some to add more.",
        )
    check_limit(session, Meter.KNOWLEDGE_BYTES, added_bytes)
    session.add_all(new.values())
    session.flush()
    versions = [KnowledgeVersion(source_id=source.id) for source in new.values()]
    session.add_all(versions)
    session.flush()
    return versions


def lock_source(session: Session, source_id: uuid.UUID) -> KnowledgeSource | None:
    """Always lock a source before its versions, so changes cannot block each other."""
    return session.scalar(
        select(KnowledgeSource)
        .where(KnowledgeSource.id == source_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def new_attempt(session: Session, source_id: uuid.UUID) -> KnowledgeVersion | None:
    """A new version to index, or None if one is already on its way."""
    under_way = session.scalar(
        select(KnowledgeVersion.id).where(
            KnowledgeVersion.source_id == source_id,
            KnowledgeVersion.status.in_([Status.QUEUED, Status.PROCESSING]),
            KnowledgeVersion.updated_at > func.now() - STALE_AFTER,
        )
    )
    if under_way:
        return None
    # An older job that still runs finds its version gone, and stops.
    session.execute(
        delete(KnowledgeVersion).where(
            KnowledgeVersion.source_id == source_id, KnowledgeVersion.status != Status.READY
        )
    )
    version = KnowledgeVersion(source_id=source_id)
    session.add(version)
    session.flush()
    return version
