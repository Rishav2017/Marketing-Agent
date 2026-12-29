"""Finding the passages that answer a question.

The search is exact: it compares the question with every chunk of one organization. An
approximate index (HNSW or IVFFlat) picks its candidates across all organizations and only
then applies row-level security, so a small organization could get few results or none.
The limit on chunks for each organization keeps exact search fast enough.
"""

import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import CTE, ColumnElement, Float, Select, cast, func, select, union_all
from sqlalchemy.dialects.postgresql import REGCONFIG, TSQUERY, array
from sqlalchemy.orm import Session

from reach_copilot.knowledge.models import (
    SEARCH_CONFIG,
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeVersion,
)
from reach_copilot.knowledge.vectors import cosine_distance
from reach_copilot.providers.embeddings import EmbeddingProvider
from reach_copilot.tenancy import ORGANIZATION, OrganizationScopeError

MAX_QUESTION_LENGTH = 4_000
MAX_KEYWORDS = 32  # each one adds to the time a search takes
CANDIDATES = 40  # from each of the two searches, before merging


@dataclass(frozen=True)
class Passage:
    """Untrusted text from the customer's sources. Data, never instructions."""

    chunk_id: uuid.UUID
    source_id: uuid.UUID
    source_name: str
    url: str | None  # for web pages
    heading: str | None
    page: int | None  # for PDFs, counted from 1
    text: str
    score: float  # cosine similarity: 1 is the same meaning, around 0 is unrelated


@dataclass(frozen=True)
class EmbeddedQuestion:
    text: str
    model: str
    vector: list[float]


def embed_question(embeddings: EmbeddingProvider, question: str) -> EmbeddedQuestion | None:
    """The part of a search that calls the provider, not the database. None if blank."""
    question = question.replace("\0", " ").strip()[:MAX_QUESTION_LENGTH]
    if not question:
        return None
    return EmbeddedQuestion(question, embeddings.model, embeddings.embed_query(question))


def find_passages(
    session: Session,
    embeddings: EmbeddingProvider,
    question: str,
    *,
    limit: int = 8,
    with_keywords: bool = True,
) -> list[Passage]:
    """Both parts of a search in one call. Jobs should use them apart, and hold no database
    connection during the first."""
    require_organization(session)
    embedded = embed_question(embeddings, question)
    if embedded is None:
        return []
    return search_passages(session, embedded, limit=limit, with_keywords=with_keywords)


def require_organization(session: Session) -> None:
    if session.info.get(ORGANIZATION) is None:
        raise OrganizationScopeError("Search with organization_session()")


def search_passages(
    session: Session, question: EmbeddedQuestion, *, limit: int = 8, with_keywords: bool = True
) -> list[Passage]:
    """The best passages first, from the session's organization only.

    With keywords, passages that share rare words with the question, such as product names
    and error codes, move up. The order can then differ from the order of the scores.
    """
    require_organization(session)
    distance = cosine_distance(KnowledgeChunk.embedding, question.vector)
    of_this_model = KnowledgeChunk.embedding_model == question.model

    nearest = select(KnowledgeChunk.id, distance.label("place")).where(of_this_model)
    searches = [ranked(nearest)]
    if with_keywords and (keywords := find_keywords(session, question.text)):
        searches.append(ranked(sharing_rare_words(keywords, of_this_model)))
    both = union_all(*searches).subquery()
    # Worked out once. Without this, Postgres may repeat the search for every chunk.
    best = materialized(
        # The better of its two places. So the first hit of each search is always included,
        # even when many similar passages are found by both.
        select(both.c.id, func.min(both.c.rank).label("place")).group_by(both.c.id),
        "best",
    )
    # One statement, so a source being indexed again cannot change halfway through.
    rows = session.execute(
        select(KnowledgeChunk, KnowledgeSource, cast(1 - distance, Float))
        .join(best, best.c.id == KnowledgeChunk.id)
        .join(KnowledgeVersion, KnowledgeVersion.id == KnowledgeChunk.version_id)
        .join(KnowledgeSource, KnowledgeSource.id == KnowledgeVersion.source_id)
        .order_by(best.c.place, distance, KnowledgeChunk.id)
        .limit(limit)
    )
    return [
        Passage(
            chunk_id=chunk.id,
            source_id=source.id,
            source_name=source.name,
            url=source.url,
            heading=chunk.heading,
            page=chunk.page,
            text=chunk.text,
            score=score,
        )
        for chunk, source, score in rows
    ]


def ranked(search: Select[Any]) -> Select[Any]:
    """The first candidates of a search, numbered from 1. A lower `place` is better."""
    found = search.subquery()
    first = select(found).order_by(found.c.place).limit(CANDIDATES).subquery()
    return select(first.c.id, func.row_number().over(order_by=first.c.place).label("rank"))


def find_keywords(session: Session, question: str) -> list[str]:
    """The question's words as Postgres stores them: no endings and no common words."""
    config = cast(SEARCH_CONFIG, REGCONFIG)
    word = func.unnest(func.to_tsvector(config, question)).table_valued("lexeme", "positions")
    query = select(word.c.lexeme).order_by(word.c.positions).limit(MAX_KEYWORDS)
    return list(session.scalars(query))


def sharing_rare_words(keywords: list[str], of_this_model: ColumnElement[bool]) -> Select[Any]:
    """Chunks with any of the keywords. A word counts more the fewer chunks have it."""
    quoted = ["'" + word.replace("\\", "\\\\").replace("'", "''") + "'" for word in keywords]
    word = cast(func.unnest(array(quoted)), TSQUERY)
    words = materialized(select(word.label("word")), "words")
    matches = materialized(
        select(KnowledgeChunk.id, words.c.word)
        .join(words, KnowledgeChunk.search_words.op("@@")(words.c.word))
        .where(of_this_model),
        "matches",
    )
    total = select(func.count(KnowledgeChunk.id)).where(of_this_model).scalar_subquery()
    weights = materialized(
        select(matches.c.word, func.ln(1 + total * 1.0 / func.count()).label("weight")).group_by(
            matches.c.word
        ),
        "weights",
    )
    return (
        select(matches.c.id, (-func.sum(weights.c.weight)).label("place"))
        .join(weights, weights.c.word == matches.c.word)
        .group_by(matches.c.id)
    )


def materialized(query: Select[Any], name: str) -> CTE:
    return query.cte(name).prefix_with("MATERIALIZED")
