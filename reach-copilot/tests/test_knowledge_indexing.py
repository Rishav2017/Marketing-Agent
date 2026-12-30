"""Reading sources in a separate process, and what the indexing job saves."""

import json
import sys
import textwrap
import time
from pathlib import Path

import pytest
from sample_files import docx_with_body, make_pdf
from sqlalchemy import select, text

from reach_copilot.knowledge import indexing, isolation
from reach_copilot.knowledge.isolation import ReadingLimits, SourceError, read_source
from reach_copilot.knowledge.models import KnowledgeChunk, KnowledgeSource, KnowledgeVersion
from reach_copilot.knowledge.sources import new_attempt
from reach_copilot.models import Role
from reach_copilot.notifications.models import Notification
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeEmbeddings
from reach_copilot.tenancy import organization_session

TESTS = Path(__file__).parent


# The separate process


def test_a_file_is_read_in_another_process():
    read = read_source("file", "guide.pdf", make_pdf(["One"], ["Two"]))

    assert [(chunk.text, chunk.page) for chunk in read.chunks] == [("One", 1), ("Two", 2)]


def test_a_reason_comes_back_from_the_process():
    with pytest.raises(SourceError) as refused:
        read_source("file", "guide.pdf", make_pdf(["Secret"], password="x"))

    assert refused.value.code == "encrypted"
    assert "password" in refused.value.message


def test_a_file_that_takes_too_long_is_stopped():
    # Within every size limit, but with millions of tiny paragraphs.
    text = "".join(f"<w:p><w:r><w:t>{n * 7919}</w:t></w:r></w:p>" for n in range(75_000))
    slow = docx_with_body(text + "<w:p/>" * 2_000_000)
    started = time.monotonic()

    with pytest.raises(SourceError) as stopped:
        read_source("file", "slow.docx", slow, ReadingLimits(seconds=2))

    assert stopped.value.code == "too_slow"
    assert time.monotonic() - started < 6


def test_a_file_that_needs_too_much_memory_is_stopped():
    heavy = b"<html><body>" + b"<b>x</b>" * 49_000

    assert read_source("file", "heavy.html", heavy).chunks
    with pytest.raises(SourceError) as stopped:
        read_source("file", "heavy.html", heavy, ReadingLimits(megabytes=100))

    assert stopped.value.code == "too_complex"


def run_as_child(monkeypatch, code):
    monkeypatch.setattr(isolation, "COMMAND", [sys.executable, "-c", textwrap.dedent(code)])


def test_a_hanging_or_crashing_reader_does_not_reach_the_worker(monkeypatch):
    run_as_child(monkeypatch, "import time; time.sleep(60)")
    with pytest.raises(SourceError) as hung:
        read_source("text", "", b"", ReadingLimits(seconds=1))
    run_as_child(monkeypatch, "import os; os.abort()")
    with pytest.raises(SourceError) as crashed:
        read_source("text", "", b"")

    assert (hung.value.code, crashed.value.code) == ("too_slow", "unreadable")


def test_the_process_cannot_see_the_workers_secrets(monkeypatch):
    monkeypatch.setenv("REACH_SESSION_SECRET", "private")
    run_as_child(
        monkeypatch,
        """
        import json, os
        print(json.dumps({"title": str("REACH_SESSION_SECRET" in os.environ), "chunks": []}))
        """,
    )

    assert read_source("text", "", b"").title == "False"


def test_a_web_page_is_read_in_the_process(monkeypatch):
    pages = {"/pricing": "<title>Prices</title><h1>Plans</h1><p>Pro costs $29.</p>"}
    run_as_child(
        monkeypatch,
        f"""
        import json, sys
        from threading import Thread
        sys.path.insert(0, {str(TESTS / "website")!r})
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from fake_internet import FakeInternet, reply
        from reach_copilot.knowledge.child import main

        internet = FakeInternet()
        internet.site("acme.com", json.loads({json.dumps(pages)!r}))
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                page = internet.pages.get((self.headers["Host"], self.path))
                (reply(page) if page else reply("", status=404))(self)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        internet.port = server.server_address[1]
        Thread(target=server.serve_forever, daemon=True).start()
        main(internet.network())
        """,
    )

    read = read_source("web_page", "http://acme.com/pricing", b"")

    assert read.title == "Prices"
    assert [(chunk.heading, chunk.text) for chunk in read.chunks] == [
        ("Plans", "Plans\n\nPro costs $29.")
    ]


def test_a_private_address_is_refused_in_the_process():
    with pytest.raises(SourceError) as refused:
        read_source("web_page", "http://127.0.0.1/", b"")

    assert refused.value.code == "private_address"


# The job


@pytest.fixture
def organization(organizations):
    return organizations[0]


@pytest.fixture
def source(session, organization):
    source = KnowledgeSource(
        organization_id=organization.id,
        kind="text",
        category="faq",
        name="FAQ",
        content_key="key",
        original=b"Old text",
        size_bytes=8,
    )
    session.add(source)
    session.commit()
    return source


@pytest.fixture
def start(database, organization, source):
    """Queues a new attempt and returns its id."""

    def queue():
        with organization_session(database, organization.id) as session:
            version = new_attempt(session, source.id)
            session.commit()
            return version.id

    return queue


@pytest.fixture
def run(database, organization):
    context = type("Context", (), {"engine": database})()
    return lambda version_id: indexing.index_version.run(
        context, str(organization.id), str(version_id)
    )


@pytest.fixture
def seen(session):
    """The statuses and texts now in the database."""

    def look():
        session.rollback()
        statuses = session.scalars(select(KnowledgeVersion.status).order_by("status"))
        texts = session.scalars(select(KnowledgeChunk.text).order_by(KnowledgeChunk.text))
        return list(statuses), list(texts)

    return look


def change_text(session, source, content):
    source.original, source.size_bytes = content, len(content)
    session.commit()


def use_embeddings(monkeypatch, embeddings):
    monkeypatch.setattr(indexing, "build_embeddings", lambda settings: embeddings)


class Embeddings(FakeEmbeddings):
    """Runs something in the middle of a job."""

    def __init__(self, during):
        super().__init__()
        self.during = during

    def embed(self, texts):
        self.during()
        return super().embed(texts)


def test_the_old_chunks_stay_until_the_new_ones_are_complete(
    monkeypatch, session, source, start, run, seen
):
    run(start())
    change_text(session, source, b"New text")
    during = []
    use_embeddings(monkeypatch, Embeddings(lambda: during.append(seen())))

    run(start())

    assert during == [(["processing", "ready"], ["Old text"])]
    assert seen() == (["ready"], ["New text"])


def test_a_failed_attempt_leaves_the_old_chunks_in_use(session, source, start, run, seen):
    run(start())
    change_text(session, source, "\u200b".encode())  # invisible, so there is nothing to read

    run(start())

    assert seen() == (["failed", "ready"], ["Old text"])
    failed = session.scalar(select(KnowledgeVersion).where(KnowledgeVersion.status == "failed"))
    assert failed.error_code == "no_readable_text"


def test_running_a_finished_job_again_changes_nothing(session, start, run, seen):
    version = start()
    run(version)
    before = session.scalars(select(KnowledgeChunk.id)).all()

    run(version)

    session.rollback()
    assert session.scalars(select(KnowledgeChunk.id)).all() == before


def test_a_job_delivered_twice_at_once_saves_once(monkeypatch, start, run, seen):
    version = start()

    def deliver_again():
        use_embeddings(monkeypatch, FakeEmbeddings())
        run(version)

    use_embeddings(monkeypatch, Embeddings(deliver_again))
    run(version)

    assert seen() == (["ready"], ["Old text"])


def test_a_source_deleted_while_it_is_indexed_stays_deleted(
    monkeypatch, session, source, start, run, seen
):
    def remove():
        session.delete(source)
        session.commit()

    use_embeddings(monkeypatch, Embeddings(remove))
    run(start())

    assert seen() == ([], [])


def test_a_service_failure_is_retried_and_then_shown(monkeypatch, session, start, run, seen):
    def unavailable():
        raise ProviderError("voyage", "secret details", retryable=True)

    use_embeddings(monkeypatch, Embeddings(unavailable))
    version = start()
    for attempt in range(1, indexing.MAX_ATTEMPTS + 1):
        with pytest.raises(ProviderError):
            run(version)
        last = attempt == indexing.MAX_ATTEMPTS
        assert seen()[0] == ["failed" if last else "queued"]

    failed = session.scalar(select(KnowledgeVersion))
    assert failed.error_code == "interrupted"
    assert "secret" not in failed.error_message


def test_a_job_whose_workers_keep_dying_is_given_up(session, start, run, seen):
    version = start()
    session.execute(
        text("UPDATE knowledge_versions SET status = 'processing', attempts = :n"),
        {"n": indexing.MAX_ATTEMPTS},
    )
    session.commit()

    run(version)

    assert seen() == (["failed"], [])


def test_the_chunk_limit_counts_other_sources_only(monkeypatch, session, source, start, run, seen):
    monkeypatch.setenv("REACH_KNOWLEDGE_MAX_CHUNKS", "1")
    run(start())
    run(start())
    assert seen() == (["ready"], ["Old text"])

    monkeypatch.setenv("REACH_KNOWLEDGE_MAX_CHUNKS", "0")
    run(start())
    assert seen() == (["failed", "ready"], ["Old text"])


def test_later_chunks_of_a_section_are_embedded_with_their_heading():
    [first, *rest] = read_source("text", "", b"# Refunds\n\n" + b"Money comes back. " * 200).chunks

    assert indexing.searchable_text(first) == first.text
    assert rest and all(
        indexing.searchable_text(chunk) == f"Refunds\n\n{chunk.text}" for chunk in rest
    )


def notices(session, kind):
    session.rollback()
    return session.scalars(select(Notification).where(Notification.kind == kind)).all()


def test_a_source_that_fails_for_good_is_told_once(
    session, organizations, source, start, run, client_for
):
    for organization in organizations:
        client_for(organization, Role.OWNER)
    client_for(organizations[0], Role.PUBLISHER)
    change_text(session, source, "\u200b".encode())
    version = start()
    run(version)
    run(version)

    [message] = notices(session, "knowledge_failed")
    assert message.organization_id == source.organization_id
    assert message.payload == {"source_id": str(source.id), "name": "FAQ"}
    assert notices(session, "integration_failed") == []


def test_an_embedding_outage_is_told_when_the_job_gives_up(
    monkeypatch, session, organization, start, run, client_for
):
    client_for(organization, Role.OWNER)

    def unavailable():
        raise ProviderError("voyage", "secret details", retryable=True)

    use_embeddings(monkeypatch, Embeddings(unavailable))
    for _source in range(2):
        version = start()
        for _attempt in range(indexing.MAX_ATTEMPTS):
            assert notices(session, "integration_failed") == [] or _source
            with pytest.raises(ProviderError):
                run(version)

    [message] = notices(session, "integration_failed")
    assert message.payload == {"service": "embeddings"}
    assert len(notices(session, "knowledge_failed")) == 2
