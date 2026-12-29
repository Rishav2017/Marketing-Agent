"""The knowledge base over HTTP, with the real worker job run in between."""

import uuid

import pytest
from redis import Redis
from sample_files import PNG, make_pdf
from sqlalchemy import func, insert, select, text
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.models import AuditLog
from reach_copilot.jobs.broker import build_broker
from reach_copilot.knowledge.indexing import index_version
from reach_copilot.knowledge.limits import MAX_FILE_BYTES
from reach_copilot.knowledge.models import KnowledgeChunk, KnowledgeSource, KnowledgeVersion
from reach_copilot.models import Role
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeEmbeddings

GUIDE = make_pdf(["Refunds take five days."], ["Support answers on weekdays."])
TABLES = (KnowledgeSource, KnowledgeVersion, KnowledgeChunk)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/knowledge/sources{rest}"


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def researcher(client_for, first):
    return client_for(first, Role.RESEARCHER)


@pytest.fixture
def work(session, database):
    """Runs every waiting indexing job, as the worker would."""

    def run():
        session.rollback()
        waiting = session.execute(
            select(KnowledgeVersion.organization_id, KnowledgeVersion.id).where(
                KnowledgeVersion.status == "queued"
            )
        ).all()
        session.rollback()
        context = type("Context", (), {"engine": database})()
        for organization_id, version_id in waiting:
            index_version.run(context, str(organization_id), str(version_id))

    return run


def upload(client, organization, data=GUIDE, name="guide.pdf", **params):
    return client.post(
        path(organization, "/files"), params={"file_name": name, **params}, content=data
    )


def add_text(client, organization, content="We ship to India.", name="Shipping"):
    response = client.post(path(organization, "/text"), json={"name": name, "text": content})
    assert response.status_code == 201, response.text
    return response.json()


def code(response):
    return response.status_code, response.json()["error"]["code"]


def count(session, model):
    session.rollback()
    return session.scalar(select(func.count()).select_from(model))


def test_an_uploaded_file_is_queued_then_indexed(app, researcher, first, work, session):
    added = upload(researcher, first)

    assert added.status_code == 201, added.text
    source = added.json()
    assert source | {"id": None, "created_at": None} == {
        "id": None,
        "kind": "file",
        "category": "product_docs",
        "name": "guide.pdf",
        "url": None,
        "size_bytes": len(GUIDE),
        "created_at": None,
        "status": "queued",
        "error": None,
        "last_indexed_at": None,
        "chunk_count": 0,
        "needs_reindex": False,
    }
    assert app.state.redis.llen("dramatiq:default") == 1

    work()

    indexed = researcher.get(path(first, f"/{source['id']}")).json()
    assert (indexed["status"], indexed["chunk_count"], indexed["error"]) == ("ready", 2, None)
    assert indexed["last_indexed_at"] is not None
    chunks = session.execute(
        select(KnowledgeChunk.page, KnowledgeChunk.text, KnowledgeChunk.embedding_model).order_by(
            KnowledgeChunk.position
        )
    ).all()
    assert [tuple(chunk) for chunk in chunks] == [
        (1, "Refunds take five days.", "fake"),
        (2, "Support answers on weekdays.", "fake"),
    ]


@pytest.mark.parametrize(
    ("data", "name", "expected"),
    [
        (PNG, "photo.png", (422, "unsupported_type")),
        (GUIDE, "guide.txt", (422, "type_mismatch")),
        (GUIDE, "guide.exe", (422, "unsupported_type")),
        (b"  \n", "empty.txt", (422, "no_readable_text")),
    ],
)
def test_a_wrong_file_is_refused_at_once(researcher, first, session, data, name, expected):
    response = upload(researcher, first, data, name)

    assert code(response) == expected
    assert count(session, KnowledgeSource) == 0


@pytest.mark.parametrize("chunked", [False, True])
def test_a_file_over_the_limit_is_refused_while_it_arrives(researcher, first, chunked):
    sent = 0

    def parts():
        nonlocal sent
        for _ in range(MAX_FILE_BYTES // 2**20 + 1):
            sent += 2**20
            yield b"x" * 2**20

    data = parts() if chunked else b"x" * (MAX_FILE_BYTES + 1)
    response = upload(researcher, first, data, "large.txt")

    assert code(response) == (413, "too_large")
    assert "20 MB" in response.json()["error"]["message"]


def test_a_file_of_the_largest_size_is_accepted(researcher, first):
    assert upload(researcher, first, b"x" * MAX_FILE_BYTES, "large.txt").status_code == 201


@pytest.mark.parametrize(
    ("sent", "saved"),
    [
        ("../../etc/notes.txt", "notes.txt"),
        ("C:\\Users\\Ann\\notes.txt", "notes.txt"),
        ("a\r\n\tb\x00\u202etxt.txt", "a btxt.txt"),
        ("x" * 500 + ".txt", "x" * 196 + ".txt"),
    ],
)
def test_file_names_are_made_safe(researcher, first, sent, saved):
    assert upload(researcher, first, b"Hello", sent).json()["name"] == saved


def test_the_same_content_is_added_once(researcher, first, client_for, organizations):
    upload(researcher, first)

    assert code(upload(researcher, first, name="copy.pdf")) == (409, "already_exists")
    other = client_for(organizations[1], Role.OWNER)
    assert upload(other, organizations[1]).status_code == 201


def test_web_pages_are_added_once_each(researcher, first):
    urls = ["example.com/pricing", "https://www.example.com/pricing/?utm_source=x", "example.com"]

    response = researcher.post(path(first, "/web-pages"), json={"urls": urls})
    again = researcher.post(path(first, "/web-pages"), json={"urls": urls[:1]})

    added = response.json()
    assert response.status_code == 201
    assert sorted(source["url"] for source in added["added"]) == [
        "https://example.com/",
        "https://www.example.com/pricing/?utm_source=x",
    ]
    assert {source["category"] for source in added["added"]} == {"website"}
    assert added["already_present"] == 1
    assert again.json() == {"added": [], "already_present": 1}


@pytest.mark.parametrize(
    "bad", ["https://www.reddit.com/r/saas/", "http://127.0.0.1/", "ftp://example.com", "nonsense"]
)
def test_one_bad_address_adds_nothing(researcher, first, session, bad):
    body = {"urls": ["https://example.com/", bad]}

    response = researcher.post(path(first, "/web-pages"), json=body)

    assert code(response) == (422, "validation_error")
    assert response.json()["error"]["fields"][0]["field"] == "urls.1"
    assert count(session, KnowledgeSource) == 0


def test_blank_text_is_refused(researcher, first):
    response = researcher.post(path(first, "/text"), json={"name": "FAQ", "text": " \n"})

    assert response.status_code == 422


def test_sources_are_listed_newest_first_with_filters(researcher, first, work):
    add_text(researcher, first, "One", "Alpha 100%")
    add_text(researcher, first, "Two", "Beta")
    work()
    upload(researcher, first)

    def names(**params):
        response = researcher.get(path(first), params=params)
        assert response.status_code == 200, response.text
        return [item["name"] for item in response.json()["items"]], response.json()["total"]

    assert names() == (["guide.pdf", "Beta", "Alpha 100%"], 3)
    assert names(page_size=1, page=2) == (["Beta"], 3)
    assert names(status="ready") == (["Beta", "Alpha 100%"], 2)
    assert names(status="queued") == (["guide.pdf"], 1)
    assert names(kind="file") == (["guide.pdf"], 1)
    assert names(search="0%") == (["Alpha 100%"], 1)


def test_people_can_see_what_was_read(researcher, first, work):
    passages = path(first, f"/{upload(researcher, first).json()['id']}/passages")
    assert researcher.get(passages).json()["total"] == 0
    work()

    shown = researcher.get(passages, params={"page": 2, "page_size": 1}).json()
    assert (shown["total"], shown["items"]) == (
        2,
        [{"heading": None, "page": 2, "text": "Support answers on weekdays."}],
    )
    assert code(researcher.get(path(first, f"/{uuid.uuid4()}/passages"))) == (404, "not_found")


def test_a_trial_search_finds_what_a_draft_would_get(
    client_for, organizations, researcher, first, work
):
    add_text(researcher, first, "Refunds take five days.", "Refunds")
    add_text(client_for(organizations[1], Role.OWNER), organizations[1], "Refunds take a year.")
    work()

    def find(question, client=researcher):
        return client.post(path(first, "/search"), json={"question": question})

    [found] = find("How long do refunds take?").json()["passages"]
    assert (found["source_name"], found["text"]) == ("Refunds", "Refunds take five days.")
    assert find(" ").status_code == 422
    assert find("refunds", client_for(first, Role.REVIEWER)).status_code == 200
    assert code(find("refunds", client_for(first, Role.ANALYST))) == (403, "not_allowed")


def test_a_trial_search_says_when_the_service_is_down(monkeypatch, researcher, first):
    def fail(*_):
        raise ProviderError("voyage", "timed out", retryable=True)

    monkeypatch.setattr(FakeEmbeddings, "embed_query", fail)
    answer = researcher.post(path(first, "/search"), json={"question": "Refunds?"})
    assert code(answer) == (503, "search_unavailable")


def test_a_failure_shows_a_reason_and_can_be_tried_again(researcher, first, work):
    broken = b"%PDF-1.7\n" + b"broken" * 50
    source = upload(researcher, first, broken).json()
    work()

    failed = researcher.get(path(first, f"/{source['id']}")).json()
    assert (failed["status"], failed["error"]["code"]) == ("failed", "corrupted")
    assert "damaged" in failed["error"]["message"]

    again = researcher.post(path(first, f"/{source['id']}/reindex"))
    assert (again.status_code, again.json()["status"], again.json()["error"]) == (
        202,
        "queued",
        None,
    )


def test_a_second_reindex_request_starts_nothing(app, researcher, first, work, session):
    source = add_text(researcher, first)
    work()
    app.state.redis.flushdb()

    for _ in range(2):
        response = researcher.post(path(first, f"/{source['id']}/reindex")).json()
        assert response["status"] == "queued"
        assert response["last_indexed_at"] is not None  # the old version is still in use
        assert response["chunk_count"] == 1

    assert app.state.redis.llen("dramatiq:default") == 1
    assert count(session, KnowledgeVersion) == 2


def test_a_lost_job_can_be_replaced(researcher, first, session):
    source = add_text(researcher, first)
    old = session.scalar(select(KnowledgeVersion.id))
    session.execute(text("UPDATE knowledge_versions SET updated_at = now() - interval '1 hour'"))
    session.commit()

    researcher.post(path(first, f"/{source['id']}/reindex"))

    session.rollback()
    assert session.scalars(select(KnowledgeVersion.id)).one() != old


def test_a_source_shows_as_failed_when_the_queue_is_down(app, researcher, first):
    app.state.broker = build_broker(Redis(host="127.0.0.1", port=1, retry=None))

    source = add_text(researcher, first)

    assert (source["status"], source["error"]["code"]) == ("failed", "interrupted")


def test_deleting_a_source_deletes_everything_of_it(researcher, first, work, session):
    source = add_text(researcher, first)
    kept = add_text(researcher, first, "Kept", "Kept")
    work()
    researcher.post(path(first, f"/{source['id']}/reindex"))

    assert researcher.delete(path(first, f"/{source['id']}")).status_code == 204

    assert code(researcher.get(path(first, f"/{source['id']}"))) == (404, "not_found")
    assert [str(source.id) for source in session.scalars(select(KnowledgeSource))] == [kept["id"]]
    assert [count(session, table) for table in TABLES] == [1, 1, 1]
    entries = session.scalars(select(AuditLog).order_by(AuditLog.number)).all()
    assert [(entry.action, entry.details) for entry in entries] == [
        ("knowledge_source_added", {"kind": "text"}),
        ("knowledge_source_added", {"kind": "text"}),
        ("knowledge_source_removed", {"kind": "text"}),
    ]


def test_limits_hold_for_each_organization(app, researcher, first, work, client_for, organizations):
    settings = app.state.settings
    app.state.settings = settings.model_copy(update={"knowledge_max_sources": 1})
    add_text(researcher, first)

    refused = researcher.post(path(first, "/text"), json={"name": "B", "text": "B"})
    assert code(refused) == (409, "limit_reached")
    add_text(client_for(organizations[1], Role.OWNER), organizations[1])

    app.state.settings = settings.model_copy(update={"knowledge_max_megabytes": 1})
    assert code(upload(researcher, first, b"x" * 2**20, "a.txt")) == (409, "limit_reached")
    assert upload(researcher, first, b"x" * 2**19, "a.txt").status_code == 201


def test_another_organization_cannot_reach_a_source(client_for, organizations, session, work):
    first, second = organizations
    owner, outsider = client_for(first, Role.OWNER), client_for(second, Role.OWNER)
    source = add_text(owner, first)
    work()

    for organization, status in ((second, "not_found"), (first, "organization_not_found")):
        one = path(organization, f"/{source['id']}")
        responses = [
            outsider.get(one),
            outsider.get(f"{one}/passages"),
            outsider.delete(one),
            outsider.post(f"{one}/reindex"),
        ]
        assert [code(response) for response in responses] == [(404, status)] * 4
    assert outsider.get(path(second)).json()["total"] == 0
    assert code(outsider.get(path(first))) == (404, "organization_not_found")
    assert code(upload(outsider, first)) == (404, "organization_not_found")
    assert [count(session, table) for table in TABLES] == [1, 1, 1]


def test_only_some_roles_may_change_the_knowledge_base(client_for, first, researcher):
    source = add_text(researcher, first)
    one = path(first, f"/{source['id']}")

    reviewer = client_for(first, Role.REVIEWER)
    assert reviewer.get(path(first)).status_code == 200
    assert reviewer.get(one).status_code == 200
    changes = [
        upload(reviewer, first),
        reviewer.post(path(first, "/text"), json={"name": "A", "text": "A"}),
        reviewer.post(path(first, "/web-pages"), json={"urls": ["example.com"]}),
        reviewer.post(f"{one}/reindex"),
        reviewer.delete(one),
    ]
    assert [code(response) for response in changes] == [(403, "not_allowed")] * 5

    analyst = client_for(first, Role.ANALYST)
    assert code(analyst.get(path(first))) == (403, "not_allowed")
    assert code(analyst.get(one)) == (403, "not_allowed")
    assert code(analyst.get(f"{one}/passages")) == (403, "not_allowed")


def test_rows_cannot_point_into_another_organization(session, organizations, researcher, first):
    add_text(researcher, first)
    session.rollback()
    source_id = session.scalar(select(KnowledgeSource.id))
    version_id = session.scalar(select(KnowledgeVersion.id))
    owner = {"id": uuid.uuid4(), "organization_id": organizations[1].id}
    rows = [
        (KnowledgeVersion, {"source_id": source_id, "status": "queued", "attempts": 0}),
        (
            KnowledgeChunk,
            {
                "version_id": version_id,
                "position": 0,
                "text": "x",
                "embedding_model": "fake",
                "embedding": [1.0] * 1024,
            },
        ),
    ]
    for model, values in rows:
        with pytest.raises(IntegrityError, match="organization_id"):
            session.execute(insert(model.__table__).values(**owner, **values))
        session.rollback()


def test_sources_are_shown_while_production_has_no_embeddings(researcher, first, app, monkeypatch):
    added = researcher.post(path(first, "/text"), json={"name": "Prices", "text": "Ten dollars."})
    assert added.status_code == 201, added.text
    settings = app.state.settings.model_copy(
        update={"environment": "production", "embedding_provider": "fake"}
    )
    monkeypatch.setattr(app.state, "settings", settings)

    assert researcher.get(path(first)).status_code == 200
    refused = researcher.post(path(first, "/search"), json={"question": "What does it cost?"})
    assert (refused.status_code, refused.json()["error"]["code"]) == (503, "search_unavailable")
